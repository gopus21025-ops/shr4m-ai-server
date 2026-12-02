import express from "express";
import path from "path";
import { fileURLToPath } from "url";

const app = express();
const PORT = process.env.PORT || 3000;
const FAL_KEY = process.env.FAL_KEY;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Пока подключена одна проверенная модель. Другие модели добавим после проверки их API-схем.
const ALLOWED_MODELS = new Set([
  "fal-ai/bytedance/seedance/v1.5/pro/text-to-video"
]);

// Временное хранилище задач в памяти сервера.
const jobs = new Map();

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "SHR4M AI backend" });
});

app.post("/api/generate", async (req, res) => {
  try {
    if (!FAL_KEY) {
      return res.status(500).json({ error: "На сервере не задан FAL_KEY." });
    }

    const { prompt, model, aspectRatio, duration, quality } = req.body ?? {};
    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "Напиши описание видео." });
    }

    const endpoint = ALLOWED_MODELS.has(model)
      ? model
      : "fal-ai/bytedance/seedance/v1.5/pro/text-to-video";

    const allowedRatios = new Set(["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]);
    const ratio = allowedRatios.has(aspectRatio) ? aspectRatio : "16:9";
    const seconds = Math.min(12, Math.max(4, Number(duration) || 5));
    const resolution = quality === "480p" ? "480p" : "720p";

    const falResponse = await fetch(`https://queue.fal.run/${endpoint}`, {
      method: "POST",
      headers: {
        "Authorization": `Key ${FAL_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        prompt: prompt.trim(),
        aspect_ratio: ratio,
        duration: String(seconds),
        resolution,
        generate_audio: true
      })
    });

    const queued = await falResponse.json();
    if (!falResponse.ok) {
      console.error("fal submit error:", queued);
      return res.status(falResponse.status).json({
        error: queued.detail || queued.error || "fal.ai не принял запрос."
      });
    }

    if (!queued.request_id || !queued.status_url || !queued.response_url) {
      console.error("Unexpected fal queue response:", queued);
      return res.status(502).json({ error: "fal.ai вернул неожиданный ответ." });
    }

    jobs.set(queued.request_id, {
      model: endpoint,
      statusUrl: queued.status_url,
      responseUrl: queued.response_url
    });

    return res.json({ jobId: queued.request_id });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Внутренняя ошибка сервера." });
  }
});

app.get("/api/status/:jobId", async (req, res) => {
  try {
    if (!FAL_KEY) {
      return res.status(500).json({ error: "На сервере не задан FAL_KEY." });
    }

    const job = jobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({
        status: "failed",
        error: "Задача не найдена. Возможно, сервер перезапускался. Запусти генерацию ещё раз."
      });
    }

    const statusResponse = await fetch(job.statusUrl, {
      headers: { "Authorization": `Key ${FAL_KEY}` }
    });
    const statusData = await statusResponse.json();

    if (!statusResponse.ok) {
      return res.status(statusResponse.status).json({
        error: statusData.detail || "Не удалось получить статус задачи."
      });
    }

    if (statusData.status !== "COMPLETED") {
      return res.json({
        status: "processing",
        message: statusData.status === "IN_QUEUE"
          ? "Задача ожидает свободный сервер fal.ai…"
          : "Видео генерируется…"
      });
    }

    if (statusData.error || statusData.error_type) {
      jobs.delete(req.params.jobId);
      return res.json({
        status: "failed",
        error: statusData.error || "fal.ai не смог завершить генерацию."
      });
    }

    const resultResponse = await fetch(job.responseUrl, {
      headers: { "Authorization": `Key ${FAL_KEY}` }
    });
    const resultData = await resultResponse.json();

    if (!resultResponse.ok || !resultData.video?.url) {
      jobs.delete(req.params.jobId);
      return res.json({
        status: "failed",
        error: resultData.detail || "В ответе fal.ai не найдена ссылка на видео."
      });
    }

    jobs.delete(req.params.jobId);
    return res.json({ status: "completed", videoUrl: resultData.video.url });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Ошибка при проверке статуса генерации." });
  }
});

app.listen(PORT, () => {
  console.log(`SHR4M AI backend listening on port ${PORT}`);
});
