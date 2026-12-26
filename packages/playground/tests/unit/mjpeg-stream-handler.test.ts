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
    const response = {
      setHeader: rs.fn(),
      write: rs.fn(() => {
        request.emit('close');
        return true;
      }),
    } as any;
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

  function startPolling(nativeUrl?: string) {
    rs.useFakeTimers();
    const request = Object.assign(new EventEmitter(), { query: {} });
    const response = Object.assign(new EventEmitter(), {
      setHeader: rs.fn(),
      write: rs.fn((chunk: unknown) => !Buffer.isBuffer(chunk)),
      destroy: rs.fn((): boolean => response.emit('close')),
    });
    const takeScreenshot = rs.fn().mockResolvedValue('FRAME');
    const handler = new MjpegStreamHandler({
      getNativeUrl: () => nativeUrl,
      getActiveInterface: () => null,
      takeScreenshot,
      canTakeScreenshot: () => true,
      isAgentReady: () => true,
    });
    const stream = handler.serve(request as any, response as any);
    return { request, response, takeScreenshot, handler, stream };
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
    await stream;
    expect(response.destroy).toHaveBeenCalledTimes(1);
    expect(response.listenerCount('drain')).toBe(0);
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
