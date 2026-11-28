import { describe, expect, it } from 'vitest';
import { upsertTable } from './toml.ts';

const table = { url: 'https://new.example/mcp', env_http_headers: { KEY: 'KEY' } };

describe('upsertTable', () => {
  it('appends a missing table', () => {
    expect(upsertTable('model = "gpt-5"\n', 'mcp_servers', 'x', { url: 'u' })).toBe(
      'model = "gpt-5"\n\n[mcp_servers.x]\nurl = "u"\n',
    );
  });

  it('replaces only the table and its subtables, keeping comments around them', () => {
    const doc = [
      '# top',
      '[mcp_servers.x]',
      'url = "https://old.example/mcp"',
      '',
      '[mcp_servers.x.env_http_headers]',
      'OLD = "OLD"',
      '',
      '# the other one',
      '[mcp_servers.y]',
      'url = "y"',
      '',
    ].join('\n');

    expect(upsertTable(doc, 'mcp_servers', 'x', table)).toBe(
      [
        '# top',
        '[mcp_servers.x]',
        'url = "https://new.example/mcp"',
        '',
        '[mcp_servers.x.env_http_headers]',
        'KEY = "KEY"',
        '',
        '# the other one',
        '[mcp_servers.y]',
        'url = "y"',
        '',
      ].join('\n'),
    );
  });

  it('refuses a server written as an inline table', () => {
    expect(() =>
      upsertTable('[mcp_servers]\nx = { url = "u" }\n', 'mcp_servers', 'x', table),
    ).toThrow('edit it by hand');
  });
});
