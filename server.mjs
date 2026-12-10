import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const MODEL_TIMEOUT_MS = 300;
const topics = new Set(["delivery", "pricing", "other"]);

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function parseJson(source) {
  try {
    return JSON.parse(source);
  } catch {
    return null;
  }
}

async function prepareDraft(text) {
  let result;
  try {
    result = parseJson(await classify(text, { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) }));
  } catch {
    return null;
  }

  const { topic, draft } = result ?? {};
  if (!topics.has(topic) || typeof draft !== "string" || !draft.trim()) {
    return null;
  }

  return { topic, draft };
}

async function handleTriage(request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);

  const input = parseJson(Buffer.concat(chunks).toString("utf8"));
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (!text) {
    return json(response, 400, { status: "invalid_input" });
  }

  const result = await prepareDraft(text);
  if (!result) {
    return json(response, 200, { status: "manual_review", topic: null, draft: null });
  }

  return json(response, 200, { status: "ready", ...result });
}

createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (request.method !== "POST" || request.url !== "/api/triage") {
    return json(response, 404, { status: "not_found" });
  }
  try {
    await handleTriage(request, response);
  } catch {
    json(response, 500, { status: "server_error" });
  }
}).listen(Number(process.env.PORT || 3000), "127.0.0.1");
