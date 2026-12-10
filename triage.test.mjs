import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const host = "127.0.0.1";
let serverProcess;
let serverUrl;

before(async () => {
  const probe = createServer().listen(0, host);
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));

  serverUrl = `http://${host}:${port}`;
  serverProcess = spawn(process.execPath, [fileURLToPath(new URL("./server.mjs", import.meta.url))], {
    env: { ...process.env, PORT: String(port) },
    stdio: "inherit",
  });

  const signal = AbortSignal.timeout(5_000);
  while (!signal.aborted && serverProcess.exitCode === null) {
    try {
      const response = await fetch(serverUrl, { signal });
      if (response.ok) {
        await response.arrayBuffer();
        return;
      }
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
    }
    await delay(20);
  }
  assert.fail("Сервер не запустился");
});

after(async () => {
  if (serverProcess?.kill()) await once(serverProcess, "close");
});

async function triage(body) {
  const response = await fetch(`${serverUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(5_000),
  });
  return { status: response.status, body: await response.json() };
}

test("в API приходит тема и непустой черновик для обычной заявки", async () => {
  const response = await triage(JSON.stringify({ text: "  Когда будет доставка?  " }));
  assert.equal(response.status, 200);
  assert.equal(response.body.status, "ready");
  assert.equal(response.body.topic, "delivery");
  assert.equal(typeof response.body.draft, "string");
  assert.ok(response.body.draft.trim());
});

const invalidInputs = [
  ["пустая строка", '{"text":""}'],
  ["строка из пробелов", JSON.stringify({ text: " \n\t " })],
  ["отсутствующее поле", "{}"],
  ["нестроковое поле", '{"text":123}'],
  ["null вместо объекта", "null"],
  ["битый JSON", '{"text":'],
];

for (const [label, body] of invalidInputs) {
  test(`HTTP 400 для неверного ввода: ${label}`, async () => {
    assert.deepEqual(await triage(body), {
      status: 400,
      body: { status: "invalid_input" },
    });
  });
}

const manualReview = {
  status: 200,
  body: { status: "manual_review", topic: null, draft: null },
};

test("таймаут AI переводит заявку на ручной разбор до ответа имитатора", async () => {
  const start = performance.now();
  const response = await triage('{"text":"[timeout]"}');
  const elapsed = performance.now() - start;

  // Запас на HTTP и планирование, но меньше задержки имитатора в 1200 мс.
  assert.ok(elapsed < 900, `Запрос занял ${Math.round(elapsed)} мс при лимите AI в 300 мс`);
  assert.deepEqual(response, manualReview);
});

for (const marker of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`сбой ${marker} переводит заявку на ручной разбор`, async () => {
    assert.deepEqual(await triage(JSON.stringify({ text: marker })), manualReview);
  });
}
