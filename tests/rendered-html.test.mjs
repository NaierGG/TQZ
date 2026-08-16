import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";

const projectRoot = new URL("../", import.meta.url);

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the Tqz product shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>Tqz — Call the next move<\/title>/i);
  assert.match(html, />Tqz</);
  assert.match(html, /What happens next\?/);
  assert.match(html, /aria-label="Open Tqz menu"/);
  assert.match(html, /BUY\. Keyboard shortcut B/);
  assert.match(html, /SELL\. Keyboard shortcut S/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton|BTC|ETH|USDT/i);
});

test("removes the temporary starter preview", async () => {
  await assert.rejects(access(new URL("app/_sites-preview/SkeletonPreview.tsx", projectRoot)));
});
