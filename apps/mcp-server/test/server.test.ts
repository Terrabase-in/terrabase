import { describe, it, expect } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { buildServer, TOOL_NAMES } from '../src/server.js';
import { createProposalStore } from '../src/proposals.js';
import { makeConfig } from './helpers.js';

async function connectedClient() {
  const server = buildServer({ config: makeConfig(), proposals: createProposalStore() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(clientTransport);
  return { client, server };
}

describe('buildServer', () => {
  it('registers all five tools with their expected names', async () => {
    const { client, server } = await connectedClient();
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([...TOOL_NAMES].sort());
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('round-trips propose_migration(sql) and returns structured content', async () => {
    const { client, server } = await connectedClient();
    try {
      const res = await client.callTool({
        name: 'propose_migration',
        arguments: { sql: 'CREATE TABLE t (id int)' },
      });
      expect(res.isError).toBeFalsy();
      const sc = res.structuredContent as {
        proposalId: string;
        sql: string;
        report: { ok: boolean; verdict: string };
        approvalToken: string;
      };
      expect(typeof sc.proposalId).toBe('string');
      expect(sc.sql).toBe('CREATE TABLE t (id int)');
      expect(sc.report.ok).toBe(true);
      expect(typeof sc.approvalToken).toBe('string');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('surfaces a tool error over the wire (isError) without crashing the transport', async () => {
    const { client, server } = await connectedClient();
    try {
      // Neither intent nor sql → the handler returns a VALIDATION_ERROR tool error.
      const res = await client.callTool({ name: 'propose_migration', arguments: {} });
      expect(res.isError).toBe(true);
      const text = (res.content as Array<{ type: string; text?: string }>)
        .map((c) => c.text ?? '')
        .join('');
      expect(text).toContain('VALIDATION_ERROR');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
