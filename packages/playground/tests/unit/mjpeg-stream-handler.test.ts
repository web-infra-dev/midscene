import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { afterEach, describe, expect, rs, test } from '@rstest/core';
import { MjpegStreamHandler } from '../../src/mjpeg-stream-handler';

describe('MjpegStreamHandler native stream', () => {
  afterEach(() => {
    rs.restoreAllMocks();
  });

  test('proxies a native HTTPS MJPEG URL with its path and query intact', async () => {
    const nativeUrl = 'https://stream.example:8443/live/mjpeg?token=secret';
    const request = new EventEmitter() as any;
    const response = { setHeader: rs.fn() } as any;
    const nativeRequest = new EventEmitter();
    const nativeResponse = {
      statusCode: 200,
      headers: { 'content-type': 'multipart/x-mixed-replace' },
      pipe: rs.fn(),
    };
    const httpsGet = rs
      .spyOn(https, 'get')
      .mockImplementation((_url: any, onResponse: any) => {
        onResponse(nativeResponse);
        return nativeRequest as any;
      });
    const handler = new MjpegStreamHandler({
      getNativeUrl: () => nativeUrl,
      getActiveInterface: () => null,
      takeScreenshot: rs.fn(),
      canTakeScreenshot: () => true,
      isAgentReady: () => true,
    });

    await handler.serve(request, response);

    expect(httpsGet).toHaveBeenCalledWith(
      new URL(nativeUrl),
      expect.any(Function),
    );
    expect(nativeResponse.pipe).toHaveBeenCalledWith(response);
    expect(response.setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'multipart/x-mixed-replace',
    );
    handler.shutdown();
  });

  test('keeps the existing HTTP stream path working', async () => {
    const nativeUrl = 'http://localhost:9100/';
    const nativeRequest = new EventEmitter();
    const nativeResponse = {
      statusCode: 200,
      headers: {},
      pipe: rs.fn(),
    };
    const httpGet = rs
      .spyOn(http, 'get')
      .mockImplementation((_url: any, onResponse: any) => {
        onResponse(nativeResponse);
        return nativeRequest as any;
      });
    const handler = new MjpegStreamHandler({
      getNativeUrl: () => nativeUrl,
      getActiveInterface: () => null,
      takeScreenshot: rs.fn(),
      canTakeScreenshot: () => true,
      isAgentReady: () => true,
    });

    await handler.serve(
      new EventEmitter() as any,
      { setHeader: rs.fn() } as any,
    );

    expect(httpGet).toHaveBeenCalledWith(
      new URL(nativeUrl),
      expect.any(Function),
    );
    handler.shutdown();
  });

  test('falls back to screenshot polling when an HTTPS stream cannot connect', async () => {
    const request = Object.assign(new EventEmitter(), { query: {} }) as any;
    const response = Object.assign(new EventEmitter(), {
      setHeader: rs.fn(),
      write: rs.fn(() => {
        request.emit('close');
        return true;
      }),
    }) as any;
    const nativeRequest = new EventEmitter();
    rs.spyOn(https, 'get').mockImplementation(() => {
      queueMicrotask(() =>
        nativeRequest.emit(
          'error',
          Object.assign(new Error('secret URL'), {
            code: 'ECONNREFUSED',
          }),
        ),
      );
      return nativeRequest as any;
    });
    const takeScreenshot = rs.fn().mockResolvedValue('FRAME');
    const handler = new MjpegStreamHandler({
      getNativeUrl: () => 'https://stream.example/live/mjpeg?token=secret',
      getActiveInterface: () => null,
      takeScreenshot,
      canTakeScreenshot: () => true,
      isAgentReady: () => true,
    });

    await handler.serve(request, response);

    expect(takeScreenshot).toHaveBeenCalledTimes(1);
    expect(response.write).toHaveBeenCalled();
    handler.shutdown();
  });
});

describe('MjpegStreamHandler polling backpressure', () => {
  afterEach(() => {
    rs.useRealTimers();
    rs.restoreAllMocks();
  });

  function startPolling(nativeUrl?: string, capture?: () => Promise<string>) {
    rs.useFakeTimers();
    const request = Object.assign(new EventEmitter(), { query: {} });
    const response = Object.assign(new EventEmitter(), {
      setHeader: rs.fn(),
      write: rs.fn((chunk: unknown) => !Buffer.isBuffer(chunk)),
      destroy: rs.fn((): boolean => response.emit('close')),
    });
    const takeScreenshot = rs.fn(capture ?? (async () => 'FRAME'));
    const recoverFromPreviewError = rs.fn(async () => null);
    const handler = new MjpegStreamHandler({
      getNativeUrl: () => nativeUrl,
      getActiveInterface: () => null,
      takeScreenshot,
      recoverFromPreviewError,
      canTakeScreenshot: () => true,
      isAgentReady: () => true,
    });
    const stream = handler.serve(request as any, response as any);
    return {
      request,
      response,
      takeScreenshot,
      recoverFromPreviewError,
      handler,
      stream,
    };
  }

  test('stops capturing until the client drains and releases listeners on disconnect', async () => {
    const { request, response, takeScreenshot, stream } = startPolling();
    await rs.advanceTimersByTimeAsync(1000);
    expect(takeScreenshot).toHaveBeenCalledTimes(1);

    response.emit('drain');
    await rs.advanceTimersByTimeAsync(1000);
    expect(takeScreenshot).toHaveBeenCalledTimes(2);
    expect(response.listenerCount('drain')).toBe(1);
    expect(response.listenerCount('close')).toBe(1);

    request.emit('close');
    await stream;
    expect(response.listenerCount('drain')).toBe(0);
    expect(response.listenerCount('close')).toBe(0);
  });

  test('allows shutdown while a client is not draining', async () => {
    const { response, handler, stream } = startPolling();
    await rs.advanceTimersByTimeAsync(1000);
    handler.shutdown();
    handler.shutdown();
    await stream;
    expect(response.destroy).toHaveBeenCalledTimes(1);
    expect(response.listenerCount('drain')).toBe(0);
  });

  test('an error on a blocked response only stops that client', async () => {
    const { request, response, handler, stream, recoverFromPreviewError } =
      startPolling();
    const secondRequest = Object.assign(new EventEmitter(), { query: {} });
    const secondResponse = Object.assign(new EventEmitter(), {
      setHeader: rs.fn(),
      write: rs.fn(() => true),
      destroy: rs.fn(),
    });
    const second = handler.serve(secondRequest as any, secondResponse as any);
    await rs.advanceTimersByTimeAsync(500);
    response.emit('error', new Error('socket failed'));
    await stream;
    expect(recoverFromPreviewError).not.toHaveBeenCalled();
    expect(response.listenerCount('drain')).toBe(0);
    expect(request.listenerCount('close')).toBe(0);
    expect(response.destroy).toHaveBeenCalledTimes(1);
    const writes = secondResponse.write.mock.calls.length;
    await rs.advanceTimersByTimeAsync(500);
    expect(secondResponse.write.mock.calls.length).toBeGreaterThan(writes);
    handler.shutdown();
    await rs.advanceTimersByTimeAsync(100);
    await second;
    expect(secondResponse.destroy).toHaveBeenCalledTimes(1);
  });

  test('discards a capture if the response closed before it finished', async () => {
    let finish!: (data: string) => void;
    const { response, stream } = startPolling(
      undefined,
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    response.emit('close');
    finish('FRAME');
    await stream;
    expect(response.write).not.toHaveBeenCalled();
    expect(response.listenerCount('drain')).toBe(0);
  });

  test('recovers from capture errors but does not retry a failed socket write', async () => {
    const lostSession = new Error('closed page');
    const capture = rs
      .fn(async () => 'FRAME')
      .mockRejectedValueOnce(lostSession);
    const { response, stream, takeScreenshot, recoverFromPreviewError } =
      startPolling(undefined, capture);
    const log = rs.spyOn(console, 'error').mockImplementation(() => {});
    response.write.mockImplementation(() => {
      throw new Error('closed socket');
    });
    await rs.advanceTimersByTimeAsync(1500);
    await stream;
    expect(takeScreenshot).toHaveBeenCalledTimes(2);
    expect(recoverFromPreviewError).toHaveBeenCalledTimes(1);
    expect(recoverFromPreviewError).toHaveBeenCalledWith(
      lostSession,
      'polling MJPEG frame capture',
    );
    expect(response.destroy).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  test('switches back to a recovered native stream without waiting for drain', async () => {
    let reachable = false;
    rs.spyOn(http, 'get').mockImplementation((_url: any, onResponse: any) => {
      onResponse({
        statusCode: reachable ? 200 : 503,
        resume: rs.fn(),
        destroy: rs.fn(),
      });
      return Object.assign(new EventEmitter(), { setTimeout: rs.fn() }) as any;
    });
    const { response, stream, takeScreenshot } = startPolling(
      'http://localhost:9100/',
    );
    await rs.advanceTimersByTimeAsync(1000);
    reachable = true;
    await rs.advanceTimersByTimeAsync(3000);
    await stream;
    expect(takeScreenshot).toHaveBeenCalledTimes(1);
    expect(response.destroy).toHaveBeenCalledTimes(1);
    expect(response.listenerCount('drain')).toBe(0);
  });
});
