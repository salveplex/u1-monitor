import { Channel, invoke } from "@tauri-apps/api/core";

export type VideoCamera = "built" | "usb";

/** Receive raw JPEG frames over a binary IPC channel and hand each one over as an object URL. */
export function subscribeCamera(camera: VideoCamera, onFrame: (url: string) => void): Promise<void> {
  const channel = new Channel<ArrayBuffer | number[]>();
  let previous = "";
  channel.onmessage = (data) => {
    const bytes = data instanceof ArrayBuffer ? data : new Uint8Array(data).buffer;
    const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
    onFrame(url);
    if (previous) URL.revokeObjectURL(previous);
    previous = url;
  };
  return invoke("subscribe_camera", { camera, onFrame: channel });
}
