// Runs speech recognition off the main thread so calls and the UI never stall while Whisper is working.
let transcriberPromise = null;

function load() {
  if (!transcriberPromise) {
    transcriberPromise = import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1")
      .then((library) => {
        library.env.allowLocalModels = true;
        library.env.allowRemoteModels = false;
        library.env.localModelPath = "/models/";
        library.env.backends.onnx.wasm.numThreads = Math.max(1, Math.min(2, (self.navigator.hardwareConcurrency || 4) - 2));
        return library.pipeline("automatic-speech-recognition", "Xenova/whisper-base", {
          dtype: "q8",
          progress_callback: (info) => {
            if (info.status === "progress" && Number.isFinite(info.progress)) self.postMessage({ type: "progress", progress: info.progress });
          }
        });
      })
      .catch((error) => {
        transcriberPromise = null;
        throw error;
      });
  }
  return transcriberPromise;
}

self.onmessage = async (event) => {
  const { type, id, audio, language } = event.data;
  try {
    const transcriber = await load();
    if (type === "load") {
      self.postMessage({ type: "ready" });
      return;
    }
    const result = await transcriber(audio, { language, task: "transcribe" });
    self.postMessage({ type: "result", id, text: (result.text || "").trim() });
  } catch (error) {
    self.postMessage({ type: type === "load" ? "load-error" : "error", id, message: String(error?.message || error) });
  }
};
