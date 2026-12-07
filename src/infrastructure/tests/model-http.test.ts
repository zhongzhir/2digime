import test from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ModelHttpError, chatComplete, chatCompleteStream } from '../model-http';

let server: http.Server;
let baseOrigin: string;
let lastAnthropicRequest: { url?: string; headers: http.IncomingHttpHeaders; body: string } | null = null;

test.before(async () => {
  server = http.createServer(async (req, res) => {
    if (req.url?.startsWith('/unauthorized/')) {
      res.writeHead(401).end('{"error":"bad key"}');
    } else if (req.url?.startsWith('/ratelimited/')) {
      res.writeHead(429).end('{"error":"slow down"}');
    } else if (req.url?.startsWith('/broken/')) {
      res.writeHead(503).end('{"error":"upstream"}');
    } else if (req.url?.startsWith('/slow/')) {
      // 故意不响应,触发 timeout / abort
    } else if (req.url?.startsWith('/anthropic-stream/')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n');
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"你"}}\n\n');
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"好"}}\n\n');
      res.write('event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n');
      res.end();
    } else if (req.url?.startsWith('/anthropic-tool/')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      lastAnthropicRequest = { url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_tool',
        model: 'claude-test',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'lookup', input: { q: '天气' } }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 9, output_tokens: 4 },
      }));
    } else if (req.url?.startsWith('/anthropic/')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      lastAnthropicRequest = { url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_1',
        model: 'claude-test',
        content: [{ type: 'text', text: 'Anthropic 正常' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 7, output_tokens: 3 },
      }));
    } else if (req.url?.startsWith('/stream/')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"lo"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    } else if (req.url?.startsWith('/reasoning-only/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { role: 'assistant', content: '', reasoning_content: '内部分析过程不得外泄' },
              finish_reason: 'stop',
            },
          ],
        }),
      );
    } else if (req.url?.startsWith('/truncated/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { role: 'assistant', content: '这是被截断的半句' },
              finish_reason: 'length',
            },
          ],
        }),
      );
    } else if (req.url?.startsWith('/truncated-empty/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { role: 'assistant', content: '', reasoning_content: '内部分析占满了 token' },
              finish_reason: 'length',
            },
          ],
        }),
      );
    } else if (req.url?.startsWith('/with-reasoning/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '最终答复正文',
                reasoning_content: '用户想要什么：分析过程',
              },
              finish_reason: 'stop',
            },
          ],
        }),
      );
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'Hello from model' }, finish_reason: 'stop' }],
          usage: { total_tokens: 42 },
        }),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.after(() => {
  server.close();
});

const baseOptions = { model: 'test-model', messages: [{ role: 'user' as const, content: 'hi' }] };

test('200 正常响应解析', async () => {
  const result = await chatComplete({ ...baseOptions, baseUrl: `${baseOrigin}/ok` });
  assert.equal(result.text, 'Hello from model');
  assert.equal(result.usage?.totalTokens, 42);
});

test('401 → unauthorized', async () => {
  await assert.rejects(
    () => chatComplete({ ...baseOptions, baseUrl: `${baseOrigin}/unauthorized` }),
    (error: unknown) => error instanceof ModelHttpError && error.kind === 'unauthorized' && error.status === 401,
  );
});

test('429 → rate_limited', async () => {
  await assert.rejects(
    () => chatComplete({ ...baseOptions, baseUrl: `${baseOrigin}/ratelimited` }),
    (error: unknown) => error instanceof ModelHttpError && error.kind === 'rate_limited',
  );
});

test('5xx → server_error', async () => {
  await assert.rejects(
    () => chatComplete({ ...baseOptions, baseUrl: `${baseOrigin}/broken` }),
    (error: unknown) => error instanceof ModelHttpError && error.kind === 'server_error' && error.status === 503,
  );
});

test('超时 → timeout(非失败伪装)', async () => {
  await assert.rejects(
    () => chatComplete({ ...baseOptions, baseUrl: `${baseOrigin}/slow`, timeoutMs: 150 }),
    (error: unknown) => error instanceof ModelHttpError && error.kind === 'timeout',
  );
});

test('调用方 abort → aborted', async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(
    () => chatComplete({ ...baseOptions, baseUrl: `${baseOrigin}/slow`, signal: controller.signal }),
    (error: unknown) => error instanceof ModelHttpError && error.kind === 'aborted',
  );
});

test('连接失败 → network', async () => {
  await assert.rejects(
    () => chatComplete({ ...baseOptions, baseUrl: 'http://127.0.0.1:1/ok', timeoutMs: 2000 }),
    (error: unknown) => error instanceof ModelHttpError && error.kind === 'network',
  );
});

test('流式最小版:增量上报并拼合全文', async () => {
  const deltas: string[] = [];
  const result = await chatCompleteStream({
    ...baseOptions,
    baseUrl: `${baseOrigin}/stream`,
    onDelta: (d) => deltas.push(d),
  });
  assert.equal(result.text, 'Hello');
  assert.deepEqual(deltas, ['Hel', 'lo']);
});

test('Anthropic Messages：请求头、system 转换与响应解析', async () => {
  lastAnthropicRequest = null;
  const result = await chatComplete({
    baseUrl: `${baseOrigin}/anthropic`,
    apiKey: 'anthropic-test-key',
    model: 'claude-test',
    protocol: 'anthropic-messages',
    temperature: 0.7,
    messages: [
      { role: 'system', content: '系统说明' },
      { role: 'user', content: '你好' },
    ],
  });
  assert.equal(result.text, 'Anthropic 正常');
  assert.equal(result.finishReason, 'end_turn');
  assert.equal(result.usage?.totalTokens, 10);
  const captured = lastAnthropicRequest as { url?: string; headers: http.IncomingHttpHeaders; body: string } | null;
  assert.ok(captured);
  assert.equal(captured.url, '/anthropic/messages');
  assert.equal(captured.headers['x-api-key'], 'anthropic-test-key');
  assert.equal(captured.headers['anthropic-version'], '2023-06-01');
  assert.equal(captured.headers.authorization, undefined);
  const payload = JSON.parse(captured.body) as Record<string, unknown>;
  assert.equal(payload.system, '系统说明');
  assert.equal(payload.max_tokens, 4096);
  assert.equal(payload.temperature, undefined);
  assert.deepEqual(payload.messages, [{ role: 'user', content: '你好' }]);
});

test('Anthropic Messages：工具定义、工具调用与工具结果转换', async () => {
  lastAnthropicRequest = null;
  const result = await chatComplete({
    baseUrl: `${baseOrigin}/anthropic-tool`,
    apiKey: 'anthropic-test-key',
    model: 'claude-test',
    protocol: 'anthropic-messages',
    messages: [
      { role: 'user', content: '查天气' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'old_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"北京"}' } }],
      },
      { role: 'tool', tool_call_id: 'old_1', content: '晴' },
    ],
    tools: [{ type: 'function', function: { name: 'lookup', description: '查询', parameters: { type: 'object' } } }],
    toolChoice: 'auto',
  });
  assert.equal(result.text, '');
  assert.equal(result.finishReason, 'tool_use');
  assert.deepEqual(result.toolCalls, [
    { id: 'toolu_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"天气"}' } },
  ]);
  const captured = lastAnthropicRequest as { body: string } | null;
  assert.ok(captured);
  const payload = JSON.parse(captured.body) as { messages: unknown[]; tools: unknown[]; tool_choice: unknown };
  assert.equal(payload.tools.length, 1);
  assert.deepEqual(payload.tool_choice, { type: 'auto' });
  assert.deepEqual(payload.messages[2], {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'old_1', content: '晴' }],
  });
});

test('Anthropic Messages 流式增量与用量解析', async () => {
  const deltas: string[] = [];
  const result = await chatCompleteStream({
    ...baseOptions,
    protocol: 'anthropic-messages',
    baseUrl: `${baseOrigin}/anthropic-stream`,
    onDelta: (delta) => deltas.push(delta),
  });
  assert.equal(result.text, '你好');
  assert.equal(result.finishReason, 'end_turn');
  assert.equal(result.usage?.totalTokens, 7);
  assert.deepEqual(deltas, ['你', '好']);
});

test('reasoning_content 不得进入用户正文；仅 content 为空时失败', async () => {
  const ok = await chatComplete({
    ...baseOptions,
    baseUrl: `${baseOrigin}/with-reasoning`,
  });
  assert.equal(ok.text, '最终答复正文');
  assert.equal(ok.finishReason, 'stop');
  assert.equal(ok.truncated, undefined);
  assert.ok(!ok.text.includes('分析过程'));

  await assert.rejects(
    () => chatComplete({ ...baseOptions, baseUrl: `${baseOrigin}/reasoning-only` }),
    (error: unknown) => error instanceof ModelHttpError && error.kind === 'bad_response',
  );
});

test('finish_reason=length → truncated', async () => {
  const result = await chatComplete({
    ...baseOptions,
    baseUrl: `${baseOrigin}/truncated`,
  });
  assert.equal(result.text, '这是被截断的半句');
  assert.equal(result.finishReason, 'length');
  assert.equal(result.truncated, true);
});

test('finish_reason=length 且 content 为空 → truncated 空正文（不得回退 reasoning）', async () => {
  const result = await chatComplete({
    ...baseOptions,
    baseUrl: `${baseOrigin}/truncated-empty`,
  });
  assert.equal(result.text, '');
  assert.equal(result.finishReason, 'length');
  assert.equal(result.truncated, true);
});
