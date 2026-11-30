# 媒体供应商示例

这里的 `.ts` 文件是可直接导入 Toonflow 的**媒体供应商适配文件**，不参与构建，也不需要编译。

## 导入方式

Toonflow → 设置 → 媒体模型 → 添加供应商 → 自定义供应商：

- 有文件：走「文件导入」→ 选择 `.ts` → 添加供应商
- 只有代码：走「粘贴代码」→ 粘贴完整文件内容 → 添加供应商

导入后在该供应商下「编辑模型」，按需修改配置项并保存。文件格式与硬性约束见 `apps/web/src/components/settings/panels/mediaModel/providerPrompt.ts`。

## 现有示例

| 文件 | 对接对象 | 已声明的模型类型 |
|---|---|---|
| `localai.ts` | 自建 [LocalAI](https://github.com/mudler/LocalAI) 实例（OpenAI 兼容 TTS） | audio |

### localai.ts

前提：LocalAI 侧已安装 TTS 后端并导入同名模型。

```bash
# 服务端（Linux，不需要容器）
./local-ai run --address <LAN-IP>:8090 \
  --models-path /data/localai/models --backends-path /data/localai/backends \
  --max-active-backends 1

# 后端 + 模型
curl -X POST http://<LAN-IP>:8090/backends/apply -H 'Content-Type: application/json' -d '{"id":"qwen3-tts-cpp"}'
curl -X POST http://<LAN-IP>:8090/models/apply   -H 'Content-Type: application/json' -d '{"id":"qwen3-tts-cpp-customvoice-q4"}'

# 无验证签名（官方 gallery 的镜像目前没签名）
```

国内环境拉模型需要镜像：启动时设 `HF_ENDPOINT=https://hf-mirror.com`。

#### 实际验证记录（2026-11-30，CT131 / Quadro P4000 + K1200）

- `POST /v1/audio/speech` 中文合成成功，24 kHz 单声道 WAV，音色 `Vivian` / `Serena` 可用（Qwen3-TTS 0.6B CustomVoice 的合法音色只有 Vivian / Serena / Dylan / Aiden / Ono_Anna / Sohee，传别的名字后端报 `custom_voice models require --speaker`）。
- 适配器的 `format=mp3` 分支：WAV 115 KB → MP3 9.8 KB 正常；`pitch`/`emotion` 会明确报错而不是静默丢弃；模型不存在的 404、后端未就绪的 500 都会转成中文提示。
- **性能**：本机只能用 CPU 后端。`cuda12-qwen3-tts-cpp` 在 P4000（sm_61）与 K1200（sm_50）上都报 `CUDA error: no kernel image is available for execution on the device`，即该 CUDA 构建不含 Pascal 内核。CPU 上 2.9 秒语音耗时约 126 秒（约 40 倍实时），可验证接口，不足以做产线。需要实时或准实时，请换 `piper`（CPU 近实时）或换含 sm_61 的构建。
- 音频转码依赖宿主的 FFmpeg 工具（`this.tool.audio.convert`），与 LocalAI 侧的 ffmpeg 无关。
