import {
  autorizar,
  erro,
  lerJson,
  localizarPedido,
  sucesso,
  textoOpcional,
} from "../../_servidor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/pedidos/imagem — sobe a imagem da arte de um pedido.
 * Header obrigatório: x-import-token.
 * {
 *   "pedidoId": "...",               // ou cliente+produto+quantidade+report_date
 *   "fileName": "arte-cliente.png",
 *   "contentType": "image/png",      // png, jpeg, webp, gif ou avif
 *   "dataBase64": "..."              // com ou sem prefixo data:...;base64,
 * }
 * Sobe para o bucket privado "artes" (mesmo caminho da tela:
 * <pedidoId>/<timestamp>-<nome>) e grava pedidos.imagem_path.
 * Limite: 10 MB já decodificados (na prática a Vercel corta o corpo da
 * requisição em ~4,5 MB, então imagens maiores que isso nem chegam aqui).
 */

const LIMITE_BYTES = 10 * 1024 * 1024;
const TIPOS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

export async function POST(req: Request) {
  const auth = autorizar(req);
  if ("resposta" in auth) return auth.resposta;
  const supabase = auth.supabase;

  const corpo = await lerJson(req);
  if (!corpo) return erro(400, "Corpo deve ser um objeto JSON válido.");

  const contentType = textoOpcional(corpo.contentType)?.toLowerCase() ?? "";
  const ext = TIPOS[contentType];
  if (!ext) {
    return erro(
      400,
      `contentType deve ser um de: ${Object.keys(TIPOS).join(", ")}.`,
    );
  }
  if (typeof corpo.dataBase64 !== "string" || !corpo.dataBase64.trim()) {
    return erro(400, "dataBase64 é obrigatório (imagem em base64).");
  }
  const base64 = corpo.dataBase64.replace(/^data:[^;,]+;base64,/, "").replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return erro(400, "dataBase64 não é um base64 válido.");
  }
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length) return erro(400, "dataBase64 decodificou para uma imagem vazia.");
  if (bytes.length > LIMITE_BYTES) {
    return erro(
      413,
      `Imagem com ${(bytes.length / 1024 / 1024).toFixed(1)} MB passa do limite de 10 MB.`,
    );
  }

  const localizado = await localizarPedido(supabase, corpo);
  if ("resposta" in localizado) return localizado.resposta;
  const pedidoId = localizado.pedido.id;

  const nomeBruto = textoOpcional(corpo.fileName) ?? `arte.${ext}`;
  const nomeSeguro =
    nomeBruto
      .split(/[\\/]/)
      .pop()!
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || `arte.${ext}`;
  const nomeFinal = nomeSeguro.toLowerCase().endsWith(`.${ext}`)
    ? nomeSeguro
    : `${nomeSeguro.replace(/\.[^.]*$/, "")}.${ext}`;
  const path = `${pedidoId}/${Date.now()}-${nomeFinal}`;

  const up = await supabase.storage
    .from("artes")
    .upload(path, bytes, { contentType, upsert: false });
  if (up.error) return erro(502, `Erro no upload da imagem: ${up.error.message}`);

  const upd = await supabase
    .from("pedidos")
    .update({ imagem_path: path })
    .eq("id", pedidoId)
    .select("id, cliente, imagem_path")
    .single();
  if (upd.error) {
    // Não deixa arquivo órfão se não conseguiu ligar ao pedido.
    await supabase.storage.from("artes").remove([path]);
    return erro(502, `Imagem subida, mas erro ao gravar no pedido: ${upd.error.message}`);
  }

  return sucesso({
    pedidoId,
    cliente: upd.data.cliente,
    imagem_path: path,
    tamanhoBytes: bytes.length,
  });
}
