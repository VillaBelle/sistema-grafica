import {
  autorizar,
  buscarTudo,
  chavePedido,
  dataValida,
  erro,
  inteiro,
  lerJson,
  localizarPedido,
  resolverGrafica,
  sucesso,
  textoOpcional,
  type Json,
  type PedidoRef,
} from "../_servidor";
import { extrairMl } from "@/lib/regras";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/pedidos — cadastra um pedido completo (vai para "A enviar",
 * salvo status informado). Header obrigatório: x-import-token.
 * {
 *   "cliente": "...", "produto": "...", "quantidade": 200,
 *   "marca": "...", "vendedora": "...", "ml": 30,
 *   "grafica": "Flycoop",            // nome (cadastra se não existir) ou grafica_id
 *   "tipo_impressao": "a3",          // "a3" | "rolo"
 *   "lote": "L: LL135-30-26 F: 10/12/2026",
 *   "report_date": "2026-12-22", "observacao": "...",
 *   "urgente": false, "prazo": "2026-12-30",
 *   "status": "a_enviar",            // "a_enviar" | "enviado" | "arquivado"
 *   "sent_at": "2026-12-22T15:00:00-03:00",  // opcional; enviado sem sent_at = agora
 *   "origem": "salesforce"           // opcional
 * }
 * Se já existir pedido com cliente+produto+quantidade+report_date, devolve o
 * existente com "duplicado": true em vez de criar outro (use
 * "forcarNovo": true para criar mesmo assim).
 *
 * PATCH /api/pedidos — atualiza os detalhes de um pedido existente,
 * localizado por "pedidoId" (ou "id") ou por
 * cliente+produto+quantidade+report_date. Aceita qualquer subconjunto dos
 * campos acima (grafica, tipo_impressao, lote, status, sent_at, observacao,
 * urgente, prazo, marca, vendedora, ml, quantidade...). POST com pedidoId/id
 * ou "atualizar": true faz o mesmo que o PATCH.
 */

const STATUS = ["a_enviar", "enviado", "arquivado"] as const;
const TIPOS = ["a3", "rolo"] as const;

/** Valida e monta os campos graváveis presentes no corpo. */
async function montarCampos(
  supabase: Parameters<typeof resolverGrafica>[0],
  corpo: Json,
  criacao: boolean,
): Promise<{ campos: Json } | { resposta: ReturnType<typeof erro> }> {
  const campos: Json = {};

  for (const campo of ["cliente", "produto", "marca", "vendedora", "lote", "observacao", "origem"] as const) {
    if (corpo[campo] === undefined) continue;
    const valor = textoOpcional(corpo[campo]);
    if (valor === undefined) return { resposta: erro(400, `${campo} deve ser texto ou null.`) };
    if ((campo === "cliente" || campo === "produto") && !valor) {
      return { resposta: erro(400, `${campo} não pode ficar vazio.`) };
    }
    campos[campo] = valor;
  }

  if (corpo.quantidade !== undefined) {
    const q = inteiro(corpo.quantidade);
    if (q === null || q <= 0) return { resposta: erro(400, "quantidade deve ser um inteiro maior que zero.") };
    campos.quantidade = q;
  }
  if (corpo.ml !== undefined) {
    if (corpo.ml === null) campos.ml = null;
    else {
      const ml = inteiro(corpo.ml);
      if (ml === null || ml <= 0) return { resposta: erro(400, "ml deve ser um inteiro positivo ou null.") };
      campos.ml = ml;
    }
  } else if (criacao && typeof campos.produto === "string") {
    campos.ml = extrairMl(campos.produto);
  }

  if (corpo.tipo_impressao !== undefined) {
    if (corpo.tipo_impressao === null) campos.tipo_impressao = null;
    else {
      const tipo = typeof corpo.tipo_impressao === "string"
        ? corpo.tipo_impressao.trim().toLowerCase()
        : "";
      if (!(TIPOS as readonly string[]).includes(tipo)) {
        return { resposta: erro(400, 'tipo_impressao deve ser "a3", "rolo" ou null.') };
      }
      campos.tipo_impressao = tipo;
    }
  }

  if (corpo.status !== undefined) {
    const status = typeof corpo.status === "string" ? corpo.status.trim().toLowerCase() : "";
    if (!(STATUS as readonly string[]).includes(status)) {
      return { resposta: erro(400, 'status deve ser "a_enviar", "enviado" ou "arquivado".') };
    }
    campos.status = status;
  }

  for (const campo of ["report_date", "prazo"] as const) {
    const valor = corpo[campo] ?? (campo === "report_date" ? corpo.reportDate : undefined);
    if (valor === undefined) continue;
    if (valor === null) campos[campo] = null;
    else if (dataValida(valor)) campos[campo] = valor;
    else return { resposta: erro(400, `${campo} deve ser uma data válida no formato YYYY-MM-DD ou null.`) };
  }

  if (corpo.urgente !== undefined) {
    if (typeof corpo.urgente !== "boolean") return { resposta: erro(400, "urgente deve ser true ou false.") };
    campos.urgente = corpo.urgente;
  }

  if (corpo.sent_at !== undefined) {
    if (corpo.sent_at === null) campos.sent_at = null;
    else if (typeof corpo.sent_at === "string" && !Number.isNaN(Date.parse(corpo.sent_at))) {
      campos.sent_at = new Date(corpo.sent_at).toISOString();
    } else {
      return { resposta: erro(400, "sent_at deve ser uma data/hora ISO válida ou null.") };
    }
  }
  // Coerência status x envio, igual à tela: enviado ganha sent_at (agora,
  // se não veio); voltar para a_enviar limpa o sent_at.
  if (campos.status === "enviado" && campos.sent_at === undefined) {
    campos.sent_at = new Date().toISOString();
  }
  if (campos.status === "a_enviar" && campos.sent_at === undefined && !criacao) {
    campos.sent_at = null;
  }

  const grafica = await resolverGrafica(supabase, corpo);
  if ("resposta" in grafica) return grafica;
  if (grafica.graficaId !== undefined) campos.grafica_id = grafica.graficaId;

  return { campos };
}

async function criar(supabase: Parameters<typeof resolverGrafica>[0], corpo: Json) {
  for (const obrigatorio of ["cliente", "produto", "quantidade"] as const) {
    if (corpo[obrigatorio] === undefined) {
      return erro(400, `${obrigatorio} é obrigatório para cadastrar o pedido.`);
    }
  }
  const montado = await montarCampos(supabase, corpo, true);
  if ("resposta" in montado) return montado.resposta;
  const campos = montado.campos;
  if (!campos.origem) campos.origem = "salesforce";

  if (corpo.forcarNovo !== true) {
    const busca = await buscarTudo<PedidoRef>(
      supabase,
      "pedidos",
      "id, cliente, produto, quantidade, report_date",
    );
    if ("resposta" in busca) return busca.resposta;
    const chave = chavePedido(
      campos.cliente as string,
      campos.produto as string,
      campos.quantidade as number,
      (campos.report_date as string | null | undefined) ?? null,
    );
    const existente = busca.linhas.find(
      (p) => chavePedido(p.cliente, p.produto, p.quantidade, p.report_date) === chave,
    );
    if (existente) {
      const { data } = await supabase.from("pedidos").select("*").eq("id", existente.id).single();
      return sucesso({ pedido: data, duplicado: true });
    }
  }

  const { data, error } = await supabase.from("pedidos").insert(campos).select("*").single();
  if (error) return erro(502, `Erro ao cadastrar pedido: ${error.message}`);
  return sucesso({ pedido: data, duplicado: false }, 201);
}

async function atualizar(supabase: Parameters<typeof resolverGrafica>[0], corpo: Json) {
  const localizado = await localizarPedido(supabase, corpo);
  if ("resposta" in localizado) return localizado.resposta;

  const montado = await montarCampos(supabase, corpo, false);
  if ("resposta" in montado) return montado.resposta;
  // cliente/produto/quantidade/report_date também servem de chave de busca;
  // regravá-los com o mesmo valor é inofensivo.
  if (!Object.keys(montado.campos).length) {
    return erro(400, "Informe ao menos um campo para atualizar.");
  }

  const { data, error } = await supabase
    .from("pedidos")
    .update(montado.campos)
    .eq("id", localizado.pedido.id)
    .select("*")
    .single();
  if (error) return erro(502, `Erro ao atualizar pedido: ${error.message}`);
  return sucesso({ pedido: data });
}

export async function POST(req: Request) {
  const auth = autorizar(req);
  if ("resposta" in auth) return auth.resposta;
  const corpo = await lerJson(req);
  if (!corpo) return erro(400, "Corpo deve ser um objeto JSON válido.");
  if (corpo.pedidoId !== undefined || corpo.id !== undefined || corpo.atualizar === true) {
    return atualizar(auth.supabase, corpo);
  }
  return criar(auth.supabase, corpo);
}

export async function PATCH(req: Request) {
  const auth = autorizar(req);
  if ("resposta" in auth) return auth.resposta;
  const corpo = await lerJson(req);
  if (!corpo) return erro(400, "Corpo deve ser um objeto JSON válido.");
  return atualizar(auth.supabase, corpo);
}
