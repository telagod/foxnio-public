import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { act, createElement as h } from "react";

const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { ClickableImage } = await import("./ImageLightbox");
const { MobileOverlayBackContext } = await import("@/hooks/useSidebarHistory");
const { nativeImageSaver } = await import("./ImageLightbox-export");

afterEach(() => {
  cleanup();
  delete window.foxnioSaveImage;
  delete window.webkit;
});

test("the native picker receives the full image, can cancel or retry and leaves Back with the preview", async () => {
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  const sent = [];
  window.foxnioSaveImage = { postMessage: (data) => sent.push(data) };
  let back;
  const view = render(h(MobileOverlayBackContext.Provider, { value: (handler) => { back = handler; } },
    h(ClickableImage, { src: "data:image/png;base64,AA==", fullSrc: "data:image/png;base64,AQID" })));
  fireEvent.click(view.getByRole("button", { name: "Open image preview" }));
  const save = view.getByRole("link", { name: "Download file" });
  for (const result of ["failed", "cancelled", "saved"]) {
    assert.equal(fireEvent.click(save), false);
    fireEvent.click(save);
    assert.deepEqual(sent.splice(0), ["image/png,AQID"]);
    await act(() => window.foxnioSaveImage.onmessage({ data: result }));
    await waitFor(() => assert.equal(save.getAttribute("aria-busy"), "false"));
    assert.equal(Boolean(view.queryByRole("alert")), result === "failed");
  }
  act(() => back());
  assert.equal(view.queryByRole("dialog"), null);
  assert.equal(back, null);
});

test("iOS only receives local image bytes and the regular web download remains available", async () => {
  const src = "data:image/webp;base64,QUJD";
  assert.equal(nativeImageSaver(src), undefined);
  const sent = [];
  window.webkit = { messageHandlers: { foxnioSaveImage: {
    async postMessage(data) { sent.push(data); return "saved"; },
  } } };
  assert.equal(nativeImageSaver("https://other.example/image.png"), undefined);
  assert.equal(nativeImageSaver("data:text/plain;base64,QUJD"), undefined);
  const signal = new AbortController().signal;
  assert.equal(await nativeImageSaver(src)(signal), "saved");
  assert.equal(await nativeImageSaver(src + "A".repeat(7 * 1024 * 1024))(signal), "tooLarge");
  assert.deepEqual(sent, ["image/webp,QUJD"]);
});

test("a paired file is read through the gateway without following redirects or exporting error bodies", async (t) => {
  const original = { fetch, FileReader: globalThis.FileReader };
  t.after(() => Object.assign(globalThis, original));
  globalThis.FileReader = window.FileReader;
  let type = "image/jpeg";
  const src = "/api/files/read?path=original.jpg";
  globalThis.fetch = async (url, options) => {
    assert.equal(url, src);
    assert.equal(options.mode, "same-origin");
    assert.equal(options.redirect, "error");
    return { ok: true, headers: new Headers(), blob: async () => new window.Blob(["ABC"], { type }) };
  };
  const sent = [];
  window.webkit = { messageHandlers: { foxnioSaveImage: {
    async postMessage(data) { sent.push(data); return "cancelled"; },
  } } };
  const save = nativeImageSaver(src);
  assert.equal(await save(new AbortController().signal), "cancelled");
  type = "application/json";
  assert.equal(await save(new AbortController().signal), "failed");
  assert.deepEqual(sent, ["image/jpeg,QUJD"]);
});
