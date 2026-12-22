import {
  autorizar,
  buscarTudo,
  chavePedido,
  dataValida,
  erro,
  inteiro,
  lerJson,
  normalizar,
  sucesso,
  textoOpcional,
  type Json,
} from "../_servidor";
import { extrairMl } from "@/lib/regras";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/importar — importa um relatório Salesforce para a aba Novos.
 * Header obrigatório: x-import-token (env IMPORT_TOKEN).
 *
 * Corpo:
 * {
 *   "reportDate": "2026-12-22",
 *   "source": "salesforce",            // opcional, padrão "salesforce"
 *   "candidates": [{ "cliente": "...", "marca": "...", "vendedora": "...",
 *                    "produto": "...", "ml": 30, "quantidade": 200 }],
 *   "discarded":  [{ ...mesmos campos..., "motivo": "Marca excluída: ..." }]
 * }
 *
 * Mesmo comportamento da importação manual da tela: cria/reusa o
 * import_batch da data+source, deduplica contra import_items e pedidos
 * (cliente+produto+quantidade+data), marca possible_duplicate quando já
 * existe pedido igual em outra data e insere candidatos/descartados.
 * Reenviar o mesmo relatório não duplica: os repetidos voltam em "ignorados".
 * A classificação (quem é candidato/descartado e o motivo) vem pronta de
 * quem chama; a aprovação em Novos continua sendo só do Alê.
 */

interface ItemEntrada {
  cliente: string;
  marca: string | null;
  vendedora: string | null;
  produto: string;
  ml: number | null;
  quantidade: number;
  motivo: string | null;
}

function validarItens(
  valor: unknown,
  campo: "candidates" | "discarded",
): { itens: ItemEntrada[] } | { mensagem: string } {
  if (valor === undefined) return { itens: [] };
  if (!Array.isArray(valor)) return { mensagem: `${campo} deve ser uma lista.` };
  const itens: ItemEntrada[] = [];
  for (let i = 0; i < valor.length; i++) {
    const bruto = valor[i] as Json;
    if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) {
      return { mensagem: `${campo}[${i}] deve ser um objeto.` };
    }
    const cliente = textoOpcional(bruto.cliente);
    if (!cliente) return { mensagem: `${campo}[${i}].cliente é obrigatório.` };
    // Descartado pode vir sem produto (motivo "Produto não informado");
    // candidato precisa do produto.
    const produto = textoOpcional(bruto.produto) ?? "";
    if (campo === "candidates" && !produto) {
      return { mensagem: `${campo}[${i}].produto é obrigatório para candidato.` };
    }
    const quantidade = inteiro(bruto.quantidade);
    if (quantidade === null || quantidade < 0 || (campo === "candidates" && quantidade === 0)) {
      return { mensagem: `${campo}[${i}].quantidade deve ser um inteiro ${campo === "candidates" ? "maior que zero" : "maior ou igual a zero"}.` };
    }
    let ml: number | null = null;
    if (bruto.ml !== undefined && bruto.ml !== null) {
      ml = inteiro(bruto.ml);
      if (ml === null || ml <= 0) return { mensagem: `${campo}[${i}].ml deve ser um inteiro positivo ou null.` };
    } else {
      ml = extrairMl(produto);
    }
    itens.push({
      cliente,
      marca: textoOpcional(bruto.marca) ?? null,
      vendedora: textoOpcional(bruto.vendedora) ?? null,
      produto,
      ml,
      quantidade,
      motivo:
        textoOpcional(bruto.motivo ?? bruto.discard_reason) ??
        (campo === "discarded" ? "Descartado na importação" : null),
    });
  }
  return { itens };
}

export async function POST(req: Request) {
  const auth = autorizar(req);
  if ("resposta" in auth) return auth.resposta;
  const supabase = auth.supabase;

  const corpo = await lerJson(req);
  if (!corpo) return erro(400, "Corpo deve ser um objeto JSON válido.");

  const reportDate = corpo.reportDate ?? corpo.report_date;
  if (!dataValida(reportDate)) {
    return erro(400, "reportDate é obrigatório no formato YYYY-MM-DD.");
  }
  const source = textoOpcional(corpo.source) ?? "salesforce";

  const candidatos = validarItens(corpo.candidates, "candidates");
  if ("mensagem" in candidatos) return erro(400, candidatos.mensagem);
  const descartados = validarItens(corpo.discarded, "discarded");
  if ("mensagem" in descartados) return erro(400, descartados.mensagem);
  const recebidos = candidatos.itens.length + descartados.itens.length;
  if (!recebidos) return erro(400, "Informe ao menos um registro em candidates ou discarded.");

  // Lote do dia: reusa se já existir (unique report_date+source).
  let { data: batch, error: erroBatch } = await supabase
    .from("import_batches")
    .select("id, total_records")
    .eq("report_date", reportDate)
    .eq("source", source)
    .maybeSingle();
  if (erroBatch) return erro(502, `Erro ao ler import_batches: ${erroBatch.message}`);
  let loteNovo = false;
  if (!batch) {
    const ins = await supabase
      .from("import_batches")
      .insert({ report_date: reportDate, source, total_records: recebidos })
      .select("id, total_records")
      .single();
    if (ins.error) {
      // Corrida com outra importação simultânea: relê o lote criado.
      const releitura = await supabase
        .from("import_batches")
        .select("id, total_records")
        .eq("report_date", reportDate)
        .eq("source", source)
        .maybeSingle();
      if (!releitura.data) {
        return erro(502, `Erro ao criar import_batch: ${ins.error.message}`);
      }
      batch = releitura.data;
    } else {
      batch = ins.data;
      loteNovo = true;
    }
  }

  // Deduplicação contra itens já importados e pedidos existentes.
  const [itensBusca, pedidosBusca] = await Promise.all([
    buscarTudo(supabase, "import_items", "cliente, produto, quantidade, report_date"),
    buscarTudo(supabase, "pedidos", "cliente, produto, quantidade, report_date"),
  ]);
  if ("resposta" in itensBusca) return itensBusca.resposta;
  if ("resposta" in pedidosBusca) return pedidosBusca.resposta;

  const jaImportados = new Set(
    itensBusca.linhas.map((i) => chavePedido(i.cliente, i.produto, i.quantidade, i.report_date)),
  );
  const jaPedidos = new Set(
    pedidosBusca.linhas.map((p) => chavePedido(p.cliente, p.produto, p.quantidade, p.report_date)),
  );
  // Pedido igual em OUTRA data (ou sem data): possível duplicado.
  const pedidoOutraData = new Set(
    pedidosBusca.linhas
      .filter((p) => p.report_date !== reportDate)
      .map((p) => `${normalizar(p.cliente)}|${normalizar(p.produto)}|${p.quantidade}`),
  );

  let nCandidatos = 0;
  let nDescartados = 0;
  let ignorados = 0;
  const novos: Json[] = [];
  const processar = (item: ItemEntrada, status: "candidato" | "descartado") => {
    const chave = chavePedido(item.cliente, item.produto, item.quantidade, reportDate);
    if (jaImportados.has(chave) || jaPedidos.has(chave)) {
      ignorados++;
      return;
    }
    jaImportados.add(chave); // também deduplica dentro do próprio payload
    if (status === "candidato") nCandidatos++;
    else nDescartados++;
    novos.push({
      batch_id: batch!.id,
      cliente: item.cliente,
      produto: item.produto,
      ml: item.ml,
      quantidade: item.quantidade,
      vendedora: item.vendedora,
      marca: item.marca,
      status,
      discard_reason: status === "descartado" ? item.motivo : null,
      report_date: reportDate,
      possible_duplicate:
        status === "candidato" &&
        pedidoOutraData.has(
          `${normalizar(item.cliente)}|${normalizar(item.produto)}|${item.quantidade}`,
        ),
    });
  };
  candidatos.itens.forEach((i) => processar(i, "candidato"));
  descartados.itens.forEach((i) => processar(i, "descartado"));

  if (novos.length) {
    const { error } = await supabase.from("import_items").insert(novos);
    if (error) return erro(502, `Erro ao inserir import_items: ${error.message}`);
    // total_records: lote novo já nasce com o total recebido; lote reusado
    // soma só o que entrou de fato (reenvio idempotente não infla).
    if (!loteNovo) {
      const { error: erroTotal } = await supabase
        .from("import_batches")
        .update({ total_records: (batch.total_records ?? 0) + novos.length })
        .eq("id", batch.id);
      if (erroTotal) return erro(502, `Itens importados, mas erro ao atualizar o lote: ${erroTotal.message}`);
    }
  }

  return sucesso({
    batchId: batch.id,
    reportDate,
    source,
    candidatos: nCandidatos,
    descartados: nDescartados,
    ignorados,
  });
}
