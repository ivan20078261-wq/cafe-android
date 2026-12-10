import { createHash } from "node:crypto";
import sharp from "sharp";

const MAX_DIMENSION = 1200;
const MAX_INPUT_BYTES = 30 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const CACHE_CONTROL =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400";

export class ImageRequestError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "ImageRequestError";
    this.statusCode = statusCode;
  }
}

function integerParameter(value, fallback, min, max) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function allowedSourceUrl(rawSource) {
  let source;
  try {
    source = new URL(rawSource);
  } catch {
    throw new ImageRequestError("URL de imagen inválida.");
  }

  if (source.protocol !== "https:") {
    throw new ImageRequestError("Sólo se permiten imágenes públicas HTTPS.");
  }

  const hostname = source.hostname.toLowerCase();
  let configuredHostname = "";
  let configuredOrigin = "";
  const configuredSupabaseUrl =
    process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;

  if (configuredSupabaseUrl) {
    try {
      const configured = new URL(configuredSupabaseUrl);
      configuredHostname = configured.hostname.toLowerCase();
      configuredOrigin = configured.origin;
    } catch {
      // Fall back to restricting requests to Supabase public storage.
    }
  }

  const isConfiguredSupabase =
    configuredOrigin === source.origin || configuredHostname === hostname;
  const isSupabasePublicStorage =
    hostname.endsWith(".supabase.co") || isConfiguredSupabase;

  if (!isSupabasePublicStorage) {
    throw new ImageRequestError("El origen de la imagen no está permitido.");
  }

  return source;
}

export async function optimizeImage(rawSource, options = {}) {
  const source = allowedSourceUrl(rawSource);
  const width = integerParameter(options.width, 400, 1, MAX_DIMENSION);
  const height = integerParameter(options.height, undefined, 1, MAX_DIMENSION);
  const fit = options.fit === "inside" ? "inside" : "cover";
  const quality = integerParameter(options.quality, 80, 1, 90);
  const outputHeight = fit === "cover" ? (height ?? width) : height;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let upstream;
  try {
    upstream = await fetch(source, {
      headers: { Accept: "image/*" },
      redirect: "error",
      signal: controller.signal,
    });
  } catch {
    throw new ImageRequestError(
      "No se pudo obtener la imagen original.",
      502,
    );
  } finally {
    clearTimeout(timeout);
  }

  if (!upstream.ok) {
    throw new ImageRequestError(
      "No se pudo obtener la imagen original.",
      upstream.status === 404 ? 404 : 502,
    );
  }

  const contentType = upstream.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("image/")) {
    throw new ImageRequestError("El recurso solicitado no es una imagen.", 415);
  }

  const declaredLength = Number(upstream.headers.get("content-length") || 0);
  if (declaredLength > MAX_INPUT_BYTES) {
    throw new ImageRequestError("La imagen original es demasiado grande.", 413);
  }

  let input;
  try {
    input = Buffer.from(await upstream.arrayBuffer());
  } catch {
    throw new ImageRequestError(
      "No se pudo leer la imagen original.",
      502,
    );
  }

  if (input.byteLength > MAX_INPUT_BYTES) {
    throw new ImageRequestError("La imagen original es demasiado grande.", 413);
  }

  try {
    return await sharp(input, { sequentialRead: true })
      .rotate()
      .resize(width, outputHeight, {
        fit,
        withoutEnlargement: true,
      })
      .webp({ quality, effort: 4 })
      .toBuffer();
  } catch {
    throw new ImageRequestError(
      "No se pudo procesar la imagen original.",
      502,
    );
  }
}

function sendText(req, res, statusCode, message, extraHeaders = {}) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  for (const [name, value] of Object.entries(extraHeaders)) {
    res.setHeader(name, value);
  }
  res.end(req.method === "HEAD" ? undefined : message);
}

export async function handleImageRequest(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(req, res, 405, "Método no permitido.", { Allow: "GET, HEAD" });
    return;
  }

  try {
    const requestUrl = new URL(req.url || "/", "http://localhost");
    const source = requestUrl.searchParams.get("url");
    if (!source) throw new ImageRequestError("Falta el parámetro url.");

    const hasHeight = requestUrl.searchParams.has("h");
    const output = await optimizeImage(source, {
      width: integerParameter(
        requestUrl.searchParams.get("w"),
        400,
        1,
        MAX_DIMENSION,
      ),
      height: hasHeight
        ? integerParameter(
            requestUrl.searchParams.get("h"),
            undefined,
            1,
            MAX_DIMENSION,
          )
        : undefined,
      fit:
        requestUrl.searchParams.get("fit") === "inside" ? "inside" : "cover",
      quality: integerParameter(requestUrl.searchParams.get("q"), 80, 1, 90),
    });

    const etag = `"${createHash("sha256")
      .update(output)
      .digest("base64url")
      .slice(0, 32)}"`;

    if (req.headers?.["if-none-match"] === etag) {
      res.statusCode = 304;
      res.setHeader("ETag", etag);
      res.setHeader("Cache-Control", CACHE_CONTROL);
      res.end();
      return;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "image/webp");
    res.setHeader("Content-Length", output.byteLength);
    res.setHeader("Cache-Control", CACHE_CONTROL);
    res.setHeader("ETag", etag);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(req.method === "HEAD" ? undefined : output);
  } catch (error) {
    if (error instanceof ImageRequestError) {
      sendText(req, res, error.statusCode, error.message);
      return;
    }

    console.error("No se pudo optimizar una imagen:", error);
    sendText(req, res, 500, "No se pudo optimizar la imagen.");
  }
}
