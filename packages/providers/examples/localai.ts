// LocalAI 媒体供应商适配器（Toonflow 2.0）
//
// 对接自建 LocalAI 实例的语音合成接口：
//   POST {apiUrl}/v1/audio/speech   （OpenAI TTS 兼容）
//   GET  {apiUrl}/v1/audio/voices   （列出模型自带音色，可选）
//
// 只声明 audio 模型：自建实例当前只装了 Qwen3-TTS 后端。
// 若之后在 LocalAI 里装了图像/视频后端，需要在本文件 models 里补条目并实现
// 对应 generateImage / generateVideo —— 没有模型条目声明的能力不会出现在界面里。

type MediaInput =
  | { type: "url"; url: string; mimeType?: string; name?: string }
  | { type: "base64"; data: string; mimeType: string; name?: string }
  | { type: "binary"; data: Uint8Array; mimeType: string; name?: string };

type MediaAsset = MediaInput & { mediaType: "image" | "video" | "audio" };

type AudioRequest = {
  model: string;
  other?: Record<string, unknown>;
  text?: string;
  prompt?: string;
  audios?: (MediaInput & { text?: string })[];
  images?: MediaInput[];
  voice?: string;
  speed?: number;
  volume?: number;
  pitch?: number;
  emotion?: string;
  language?: string;
  normalizeText?: boolean;
  format?: string;
  sampleRate?: number;
  bitrateKbps?: number;
};

type AudioConvertOptions = { format: "wav" | "mp3"; sampleRate?: number; bitrateKbps?: number };

type ProviderContext = {
  config: Record<string, unknown>;
  signal?: AbortSignal;
  tool: {
    fetch: typeof fetch;
    audio: { convert(input: Uint8Array, options: AudioConvertOptions): Promise<{ data: Uint8Array; mimeType: string }> };
    errorMessage(value: unknown): string;
  };
};

/** 单次合成的最长等待时间；超时按本地超时处理，不代表远端任务结果。 */
const SYNTHESIS_TIMEOUT_MS = 600000;

/** LocalAI 接受 0.25–4.0 的语速倍率。 */
const MIN_SPEED = 0.25;
const MAX_SPEED = 4;

function baseUrl(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) throw new Error("请先在供应商配置里填写 LocalAI 地址，例如 http://192.168.144.131:8090");
  if (!/^https?:\/\//i.test(value)) throw new Error("LocalAI 地址需要以 http:// 或 https:// 开头");
  return value.replace(/\/+$/, "").replace(/\/v1$/i, "");
}

async function failure(response: Response, context: ProviderContext): Promise<never> {
  const body = await response.text().catch(() => "");
  const detail = context.tool.errorMessage(body) || body.slice(0, 300);
  if (response.status === 404) {
    throw new Error(`LocalAI 找不到该模型或接口（HTTP 404）。请先在 LocalAI 中安装该模型：${detail}`);
  }
  if (response.status === 503) {
    throw new Error(`LocalAI 后端未就绪或显存不足（HTTP 503）：${detail}`);
  }
  throw new Error(`LocalAI 合成失败（HTTP ${response.status}）：${detail || response.statusText}`);
}

export default {
  id: "localai",
  label: "LocalAI（自建）",
  version: "2.0.0",
  readme:
    "自建 LocalAI 实例的语音合成适配器。\n\n" +
    "**使用前提**：LocalAI 服务端已安装 Qwen3-TTS 后端并导入同名模型，且 Toonflow 服务端能访问该地址（不要填 localhost，除非两者同机）。\n\n" +
    "**配置项**：只有接口地址，默认为 `http://192.168.144.131:8090`。当前部署未开启鉴权，因此不需要 API Key；如果之后给 LocalAI 打开了鉴权，这个适配器需要补一个 apiKey 字段。\n\n" +
    "**能力**：文本转语音（中文/多语言），支持音色、语速、采样率、输出格式（mp3/wav）。\n\n" +
    "**已知限制**：LocalAI 不返回逐句/逐词时间戳，字幕对齐需要在产线侧按句合成或用 ASR 反推；不支持参考音频克隆（Qwen3-TTS 的克隆音色需在 LocalAI 侧用 Base 模型配置）。\n\n" +
    "**性能**：本实例跑的是 CPU 后端（cuda12 版 qwen3-tts-cpp 不含 Pascal 内核，P4000/K1200 上都报 no kernel image）。实测一句话约 100–115 秒，比实时慢约 30 倍，够验证接口、不够做产线；要提速要么换 piper（CPU 近实时）要么换支持 sm_61 的构建。",
  rules: [
    {
      type: "input",
      field: "apiUrl",
      title: "LocalAI 地址",
      value: "http://192.168.144.131:8090",
      props: { placeholder: "http://192.168.144.131:8090" },
      validate: [{ required: true, message: "请填写 LocalAI 地址" }],
    },
  ],
  models: [
    {
      id: "qwen3-tts-cpp-customvoice-q4",
      label: "Qwen3-TTS 0.6B 中文（LocalAI）",
      type: "audio",
      voices: [
        { title: "Vivian（中文女声）", voice: "Vivian" },
        { title: "Serena（中文女声）", voice: "Serena" },
        { title: "Dylan（中文京腔男声）", voice: "Dylan" },
        { title: "Aiden（英文男声）", voice: "Aiden" },
        { title: "Ono_Anna（日文女声）", voice: "Ono_Anna" },
        { title: "Sohee（韩文女声）", voice: "Sohee" },
      ],
    },
  ],
  async generateAudio(this: ProviderContext, request: AudioRequest): Promise<MediaAsset[]> {
    const text = (request.text ?? request.prompt ?? "").trim();
    if (!text) throw new Error("请填写要朗读的文本");
    if (text.length > 5000) throw new Error("单次朗读文本请控制在 5000 字以内，长文请分段合成");
    const model = (request.model ?? "").trim();
    if (!model) throw new Error("请选择 LocalAI 模型");
    if (request.pitch !== undefined && request.pitch !== 0) {
      throw new Error("Qwen3-TTS 不支持音调（pitch）调整，请改用情绪或参考音频");
    }
    if (request.emotion !== undefined && request.emotion !== "") {
      throw new Error("当前 LocalAI 模型不支持情绪参数，请移除情绪设置");
    }

    const url = `${baseUrl(this.config.apiUrl)}/v1/audio/speech`;
    const body: Record<string, unknown> = { model, input: text, response_format: "wav" };
    if (request.voice) body.voice = request.voice;
    if (request.language) body.language = request.language;
    if (typeof request.speed === "number" && Number.isFinite(request.speed) && request.speed > 0) {
      if (request.speed < MIN_SPEED || request.speed > MAX_SPEED) {
        throw new Error(`语速需要在 ${MIN_SPEED}–${MAX_SPEED} 之间`);
      }
      body.speed = request.speed;
    }
    if (typeof request.sampleRate === "number" && request.sampleRate > 0) body.sample_rate = request.sampleRate;
    if (request.other && typeof request.other === "object") {
      // 只并入模型参数白名单里的键，不允许覆盖鉴权或核心字段。
      for (const key of ["num_frames", "max_frames", "temperature", "top_p", "repetition_penalty"]) {
        const value = (request.other as Record<string, unknown>)[key];
        if (value !== undefined) body.params = { ...(body.params as Record<string, unknown> | undefined), [key]: String(value) };
      }
    }

    let response: Response;
    try {
      response = await this.tool.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([this.signal ?? new AbortController().signal, AbortSignal.timeout(SYNTHESIS_TIMEOUT_MS)]),
      });
    } catch (error) {
      if (this.signal?.aborted) throw new Error("生成已取消");
      const name = (error as { name?: string } | undefined)?.name ?? "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new Error(`等待 LocalAI 合成超时（${Math.round(SYNTHESIS_TIMEOUT_MS / 1000)} 秒）。CPU 推理较慢时请缩短文本或改用 GPU 后端`);
      }
      throw new Error(`无法连接 LocalAI：${(error as { message?: string })?.message ?? "网络错误"}。请确认地址与端口可达`);
    }
    if (!response.ok) await failure(response, this);

    let data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength < 128) throw new Error("LocalAI 返回的音频为空，请检查服务端日志");

    const wanted = (request.format ?? "wav").toLowerCase();
    if (wanted === "mp3") {
      const converted = await this.tool.audio.convert(data, {
        format: "mp3",
        ...(request.sampleRate ? { sampleRate: request.sampleRate } : {}),
        ...(request.bitrateKbps ? { bitrateKbps: request.bitrateKbps } : {}),
      });
      return [{
        type: "binary",
        data: converted.data,
        mimeType: converted.mimeType || "audio/mpeg",
        mediaType: "audio",
        name: `localai-tts-${Date.now()}.mp3`,
      }];
    }
    if (wanted !== "wav") throw new Error(`当前只支持 wav 与 mp3 输出，收到 ${wanted}`);
    return [{
      type: "binary",
      data,
      mimeType: "audio/wav",
      mediaType: "audio",
      name: `localai-tts-${Date.now()}.wav`,
    }];
  },
};
