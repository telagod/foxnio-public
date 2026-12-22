import { MAX_ATTACHED_IMAGE_BYTES, readBase64 } from "@/lib/image-attachments";

type SaveResult = "saved" | "cancelled" | "failed" | "tooLarge";
type ImageHost = {
  foxnioSaveImage?: {
    postMessage(data: string): void;
    onmessage?: ((event: MessageEvent<SaveResult>) => void) | null;
  };
  webkit?: { messageHandlers?: { foxnioSaveImage?: { postMessage(data: string): Promise<SaveResult> } } };
};

/** WebViews do not implement the download attribute for inline images. Only
 * transfer bytes from this app. External links keep the browser's normal behavior. */
export function nativeImageSaver(src: string) {
  const host = window as Window & ImageHost;
  const android = host.foxnioSaveImage;
  const ios = host.webkit?.messageHandlers?.foxnioSaveImage;
  if (!android && !ios) return;
  const inline = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(src);
  if (!inline) {
    try {
      if (new URL(src, window.location.href).origin !== window.location.origin) return;
    } catch {
      return;
    }
  }

  return async (signal: AbortSignal): Promise<SaveResult> => {
    let data: string;
    if (inline) {
      // Inline attachments already carry the original bytes. Avoid a second decode and encode.
      if (src.length - inline[0].length > Math.ceil(MAX_ATTACHED_IMAGE_BYTES / 3) * 4) return "tooLarge";
      data = inline[1].toLowerCase() + "," + src.slice(inline[0].length);
    } else {
      const response = await fetch(src, { signal, redirect: "error", mode: "same-origin" });
      if (!response.ok) return "failed";
      if (Number(response.headers.get("Content-Length")) > MAX_ATTACHED_IMAGE_BYTES) return "tooLarge";
      const file = await response.blob();
      if (!file.type.startsWith("image/") || !file.size) return "failed";
      if (file.size > MAX_ATTACHED_IMAGE_BYTES) return "tooLarge";
      data = file.type.split(";")[0] + "," + await readBase64(file);
    }
    if (signal.aborted) return "cancelled";
    if (ios) return ios.postMessage(data);
    return new Promise((resolve) => {
      android!.onmessage = (event) => {
        android!.onmessage = null;
        resolve(event.data);
      };
      android!.postMessage(data);
    });
  };
}
