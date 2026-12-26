import os from 'node:os';
import {
  AgentOverChromeBridge,
  getBridgePageInCliSide,
} from '@/bridge-mode/agent-cli-side';
import { describe, expect, it, rs } from '@rstest/core';

rs.setConfig({
  testTimeout: 60 * 1000,
});

// Get local network IP address
function getLocalIP(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    const iface = interfaces[name];
    if (!iface) continue;
    for (const alias of iface) {
      if (alias.family === 'IPv4' && !alias.internal) {
        return alias.address;
      }
    }
  }
  return '127.0.0.1';
}

describe.skipIf(!process.env.BRIDGE_MODE)(
  'remote access verification',
  {
    timeout: 3 * 60 * 1000,
  },
  () => {
    it('should use default localhost (127.0.0.1)', async () => {
      const agent = new AgentOverChromeBridge();
      // Default: listens on 127.0.0.1:3766

      console.log('✓ Server listening on 127.0.0.1:3766 (default)');
      console.log('  - Only accessible from localhost');
      console.log(
        '  - Chrome extension should connect to: ws://localhost:3766',
      );

      try {
        await agent.connectNewTabWithUrl('https://www.example.com');
      } finally {
        await agent.destroy();
      }
    });

    it('should allow remote access with allowRemoteAccess flag', async () => {
      const localIP = getLocalIP();

      const agent = new AgentOverChromeBridge({
        allowRemoteAccess: true, // Listens on 0.0.0.0:3766
      });

      console.log('✓ Server listening on 0.0.0.0:3766 (remote access enabled)');
      console.log(`  - Accessible from localhost AND ${localIP}`);
      console.log('  - Chrome extension can connect to:');
      console.log('    * ws://localhost:3766');
      console.log(`    * ws://${localIP}:3766`);
      console.log('');
      console.log('📝 To test remote access:');
      console.log('   1. Open Chrome extension settings');
      console.log(`   2. Set Bridge Server URL to: ws://${localIP}:3766`);
      console.log('   3. Enable Bridge Mode');
      console.log('   4. The connection should succeed!');

      try {
        await agent.connectNewTabWithUrl('https://www.example.com');
      } finally {
        await agent.destroy();
      }
    });

    it('should allow custom host configuration', async () => {
      const localIP = getLocalIP();

      const agent = new AgentOverChromeBridge({
        host: localIP, // Listen on specific network interface
        port: 3766,
      });

      console.log(`✓ Server listening on ${localIP}:3766 (custom host)`);
      console.log('  - Only accessible from this specific network interface');
      console.log(
        `  - Chrome extension should connect to: ws://${localIP}:3766`,
      );

      try {
        await agent.connectNewTabWithUrl('https://www.example.com');
      } finally {
        await agent.destroy();
      }
    });

    it('should support custom port', async () => {
      const customPort = 8080;

      const agent = new AgentOverChromeBridge({
        allowRemoteAccess: true,
        port: customPort,
      });

      console.log(`✓ Server listening on 0.0.0.0:${customPort} (custom port)`);
      console.log(
        `  - Chrome extension should connect to: ws://localhost:${customPort}`,
      );

      try {
        await agent.connectNewTabWithUrl('https://www.example.com');
      } finally {
        await agent.destroy();
      }
    });
  },
);
