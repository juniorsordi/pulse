/*
 * Armazenamento de arquivos: disco local (padrao) ou bucket S3 privado.
 * Com PULSO_S3_BUCKET definido, os mesmos caminhos viram chaves no bucket:
 *   <area>/<caminho relativo a raiz>
 * A assinatura (AWS SigV4) usa so o node:crypto, sem SDK.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");
const hmac = (k, v) => crypto.createHmac("sha256", k).update(v).digest();
const encodeSegment = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function s3Enabled() {
  return Boolean(process.env.PULSO_S3_BUCKET);
}

function s3Config() {
  const cfg = {
    bucket: process.env.PULSO_S3_BUCKET,
    region: process.env.PULSO_S3_REGION || "sa-east-1",
    accessKeyId: process.env.PULSO_S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.PULSO_S3_SECRET_ACCESS_KEY,
    // Opcional: servico compativel com S3 (MinIO, R2). Usa estilo de caminho.
    endpoint: process.env.PULSO_S3_ENDPOINT || "",
  };
  if (!cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error("Defina PULSO_S3_ACCESS_KEY_ID e PULSO_S3_SECRET_ACCESS_KEY.");
  }
  return cfg;
}

/** Cabecalhos assinados (SigV4) para uma requisicao ao S3. */
export function signS3Request({ method, url, headers = {}, body = "", region, accessKeyId, secretAccessKey, now = new Date() }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const all = { ...headers, host: u.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const names = Object.keys(lower).sort();
  const signedHeaders = names.join(";");
  const canonical = [method, u.pathname, "", ...names.map((n) => `${n}:${lower[n]}`), "", signedHeaders, payloadHash].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = [day, region, "s3", "aws4_request"].reduce((k, part) => hmac(k, part), `AWS4${secretAccessKey}`);
  const signature = crypto.createHmac("sha256", key).update(toSign).digest("hex");
  const { host: _host, ...out } = lower;
  out.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

async function s3Fetch(method, key, { body, headers = {} } = {}) {
  const cfg = s3Config();
  const encoded = key.split("/").map(encodeSegment).join("/");
  const url = cfg.endpoint
    ? `${cfg.endpoint.replace(/\/$/, "")}/${cfg.bucket}/${encoded}`
    : `https://${cfg.bucket}.s3.${cfg.region}.amazonaws.com/${encoded}`;
  const signed = signS3Request({ method, url, headers, body: body || "", ...cfg });
  return fetch(url, { method, headers: signed, body, signal: AbortSignal.timeout(60_000) });
}

async function s3Fail(res, action) {
  const detail = (await res.text().catch(() => "")).match(/<Code>([^<]+)<\/Code>/)?.[1] || "";
  throw new Error(`S3 ${action} falhou (${res.status}${detail ? ` ${detail}` : ""}).`);
}

function keyFor(area, root, filePath) {
  const rel = path.relative(path.resolve(root), path.resolve(filePath));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("Caminho de arquivo invalido.");
  return `${area}/${rel.split(path.sep).join("/")}`;
}

export async function saveFile(area, root, filePath, buf, mime) {
  if (!s3Enabled()) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, buf);
    return;
  }
  const res = await s3Fetch("PUT", keyFor(area, root, filePath), {
    body: buf,
    headers: { "content-type": mime, "x-amz-server-side-encryption": "AES256" },
  });
  if (!res.ok) await s3Fail(res, "PUT");
}

export async function removeFile(area, root, filePath) {
  if (!s3Enabled()) {
    fs.rmSync(filePath, { force: true });
    return;
  }
  const res = await s3Fetch("DELETE", keyFor(area, root, filePath));
  if (!res.ok && res.status !== 404) await s3Fail(res, "DELETE");
}

/**
 * Envia o arquivo na resposta, ja com os cabecalhos definidos por quem chamou.
 * Devolve false se o arquivo nao existe. Vai em streaming (sem o limite de 4,5 MB da Vercel).
 */
export async function sendStoredFile(res, area, root, filePath) {
  if (!s3Enabled()) {
    if (!fs.existsSync(filePath)) return false;
    res.sendFile(path.resolve(filePath));
    return true;
  }
  const obj = await s3Fetch("GET", keyFor(area, root, filePath));
  if (obj.status === 404) return false;
  if (!obj.ok) await s3Fail(obj, "GET");
  const length = obj.headers.get("content-length");
  if (length) res.setHeader("Content-Length", length);
  await pipeline(Readable.fromWeb(obj.body), res);
  return true;
}
