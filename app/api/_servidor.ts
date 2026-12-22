import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Helper compartilhado das rotas /api/* usadas pela Belle para alimentar o
 * Sistema Gráfica de fora (importação Salesforce, pedidos e imagem da arte).
 *
 * Segurança:
 * - Toda rota exige o header `x-import-token` igual à env IMPORT_TOKEN
 *   (comparação em tempo constante). Sem token ou token errado: 401.
 * - O acesso ao banco usa SUPABASE_SERVICE_ROLE_KEY (ignora RLS) somente no
 *   servidor. Nunca use NEXT_PUBLIC_ nessa chave: ela não pode ir ao client.
 * - Se alguma env faltar, a rota responde 500 nomeando as variáveis que
 *   faltam, sem vazar nenhum valor.
 */

export type Json = Record<string, unknown>;

export function erro(status: number, mensagem: string): NextResponse {
  return NextResponse.json(
    { ok: false, erro: mensagem },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export function sucesso(dados: Json, status = 200): NextResponse {
  return NextResponse.json(
    { ok: true, ...dados },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function tokenConfere(recebido: string | null, esperado: string): boolean {
  if (!recebido) return false;
  // Hash dos dois lados: buffers sempre do mesmo tamanho p/ timingSafeEqual.
  const a = createHash("sha256").update(recebido).digest();
  const b = createHash("sha256").update(esperado).digest();
  return timingSafeEqual(a, b);
}

export type Autorizacao =
  | { supabase: SupabaseClient }
  | { resposta: NextResponse };

/** Valida o token e devolve o client service_role, ou a resposta de erro. */
export function autorizar(req: Request): Autorizacao {
  const importToken = process.env.IMPORT_TOKEN;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const faltando = [
    !importToken && "IMPORT_TOKEN",
    !url && "NEXT_PUBLIC_SUPABASE_URL",
    !serviceKey && "SUPABASE_SERVICE_ROLE_KEY",
  ].filter(Boolean) as string[];
  if (faltando.length) {
    return {
      resposta: erro(
        500,
        `API não configurada no servidor: falta(m) a(s) variável(is) ${faltando.join(", ")} na Vercel.`,
      ),
    };
  }

  if (!tokenConfere(req.headers.get("x-import-token"), importToken!)) {
    return { resposta: erro(401, "Token de importação ausente ou inválido.") };
  }

  const supabase = createClient(url!, serviceKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { supabase };
}

/** Lê o corpo JSON; devolve null se não for um objeto JSON válido. */
export async function lerJson(req: Request): Promise<Json | null> {
  try {
    const corpo = (await req.json()) as unknown;
    if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return null;
    return corpo as Json;
  } catch {
    return null;
  }
}

// ---------- validação de campos ----------

export function textoOpcional(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t === "" ? null : t;
}

export function inteiro(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return parseInt(v, 10);
  return null;
}

export function dataValida(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Mesma normalização da tela: sem acento/caixa, só letras e números. */
export function normalizar(t: string): string {
  return t
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function chavePedido(
  cliente: string,
  produto: string,
  quantidade: number,
  reportDate: string | null,
): string {
  return `${normalizar(cliente)}|${normalizar(produto)}|${quantidade}|${reportDate ?? ""}`;
}

interface LinhaChave {
  cliente: string;
  produto: string;
  quantidade: number;
  report_date: string | null;
}

/** Busca todas as linhas de uma tabela (paginando; o padrão do Supabase é 1000). */
export async function buscarTudo<T extends LinhaChave>(
  supabase: SupabaseClient,
  tabela: "pedidos" | "import_items",
  colunas: string,
): Promise<{ linhas: T[] } | { resposta: NextResponse }> {
  const linhas: T[] = [];
  const pagina = 1000;
  for (let de = 0; ; de += pagina) {
    const { data, error } = await supabase
      .from(tabela)
      .select(colunas)
      .range(de, de + pagina - 1);
    if (error) {
      return { resposta: erro(502, `Erro ao ler ${tabela}: ${error.message}`) };
    }
    linhas.push(...((data ?? []) as unknown as T[]));
    if (!data || data.length < pagina) break;
  }
  return { linhas };
}

export interface PedidoRef extends LinhaChave {
  id: string;
}

/**
 * Localiza um pedido pelo id (id/pedidoId) ou pela chave
 * cliente+produto+quantidade+report_date (report_date pode ser null/omitida,
 * casando só com pedidos sem data de relatório).
 */
export async function localizarPedido(
  supabase: SupabaseClient,
  corpo: Json,
): Promise<{ pedido: PedidoRef } | { resposta: NextResponse }> {
  const id = textoOpcional(corpo.pedidoId ?? corpo.id);
  if (id) {
    const { data, error } = await supabase
      .from("pedidos")
      .select("id, cliente, produto, quantidade, report_date")
      .eq("id", id)
      .maybeSingle();
    if (error) return { resposta: erro(502, `Erro ao buscar pedido: ${error.message}`) };
    if (!data) return { resposta: erro(404, `Pedido ${id} não encontrado.`) };
    return { pedido: data as PedidoRef };
  }

  const cliente = textoOpcional(corpo.cliente);
  const produto = textoOpcional(corpo.produto);
  const quantidade = inteiro(corpo.quantidade);
  const reportDate = corpo.report_date ?? corpo.reportDate ?? null;
  if (!cliente || !produto || quantidade === null) {
    return {
      resposta: erro(
        400,
        "Informe pedidoId ou cliente+produto+quantidade (+ report_date) para localizar o pedido.",
      ),
    };
  }
  if (reportDate !== null && !dataValida(reportDate)) {
    return { resposta: erro(400, "report_date deve ser uma data válida no formato YYYY-MM-DD.") };
  }

  const busca = await buscarTudo<PedidoRef>(
    supabase,
    "pedidos",
    "id, cliente, produto, quantidade, report_date",
  );
  if ("resposta" in busca) return busca;
  const chave = chavePedido(cliente, produto, quantidade, reportDate as string | null);
  const achados = busca.linhas.filter(
    (p) => chavePedido(p.cliente, p.produto, p.quantidade, p.report_date) === chave,
  );
  if (!achados.length) {
    return { resposta: erro(404, "Nenhum pedido encontrado com cliente+produto+quantidade+report_date informados.") };
  }
  if (achados.length > 1) {
    return {
      resposta: erro(
        409,
        `Há ${achados.length} pedidos com essa chave; informe o pedidoId para desambiguar.`,
      ),
    };
  }
  return { pedido: achados[0] };
}

/**
 * Resolve a gráfica pelo nome (sem importar acento/caixa) ou grafica_id.
 * Nome novo é cadastrado na hora. Retorna undefined se o campo não veio.
 */
export async function resolverGrafica(
  supabase: SupabaseClient,
  corpo: Json,
): Promise<{ graficaId: string | null | undefined } | { resposta: NextResponse }> {
  if (corpo.grafica_id !== undefined) {
    const id = textoOpcional(corpo.grafica_id);
    if (id === undefined) return { resposta: erro(400, "grafica_id deve ser texto ou null.") };
    return { graficaId: id };
  }
  if (corpo.grafica === undefined) return { graficaId: undefined };
  const nome = textoOpcional(corpo.grafica);
  if (nome === undefined) return { resposta: erro(400, "grafica deve ser o nome (texto) ou null.") };
  if (nome === null) return { graficaId: null };

  const { data, error } = await supabase.from("graficas").select("id, nome");
  if (error) return { resposta: erro(502, `Erro ao ler gráficas: ${error.message}`) };
  const existente = (data ?? []).find(
    (g: { id: string; nome: string }) => normalizar(g.nome) === normalizar(nome),
  );
  if (existente) return { graficaId: existente.id };

  const ins = await supabase
    .from("graficas")
    .insert({ nome })
    .select("id")
    .single();
  if (ins.error) return { resposta: erro(502, `Erro ao cadastrar gráfica: ${ins.error.message}`) };
  return { graficaId: ins.data.id as string };
}
