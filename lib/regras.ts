import type { TipoImpressao } from "./tipos";

/**
 * Regras de produção do Painel da Gráfica (confirmadas por Alê em 2026-12-15):
 * - Pedidos de até 400 unidades levam +25 (erros/faltas de produção).
 * - Folha A3: sempre com o lote da fábrica do dia; capacidade por folha
 *   conforme o ml (30=25, 60=16, 150=10, 500=4); arredonda p/ folhas cheias.
 * - Rolo: sem lote; +10% abaixo de 1.000 unidades, +15% a partir de 1.000.
 * Ordem de cálculo (proposta registrada, sem confirmação explícita):
 * primeiro o +25, depois a regra de impressão.
 */
export const CAPACIDADE_A3: Record<number, number> = {
  30: 25,
  60: 16,
  150: 10,
  500: 4,
};

export interface Producao {
  base: number; // quantidade + 25 (quando aplicável)
  producao: number; // unidades finais a produzir/imprimir
  folhas: number | null; // folhas A3, quando tipo = a3
  detalhe: string;
}

export function calcularProducao(
  quantidade: number,
  tipo: TipoImpressao | null,
  ml: number | null,
): Producao {
  const base = quantidade <= 400 ? quantidade + 25 : quantidade;
  const extra = quantidade <= 400 ? " (+25)" : "";

  if (tipo === "a3") {
    const cap = ml ? CAPACIDADE_A3[ml] : undefined;
    if (!cap) {
      return {
        base,
        producao: base,
        folhas: null,
        detalhe: `${base} un.${extra} — informe o ml p/ calcular folhas A3`,
      };
    }
    const folhas = Math.ceil(base / cap);
    return {
      base,
      producao: folhas * cap,
      folhas,
      detalhe: `${folhas} folha(s) A3 × ${cap} = ${folhas * cap} un.${extra}`,
    };
  }

  if (tipo === "rolo") {
    const pct = quantidade < 1000 ? 0.1 : 0.15;
    const producao = Math.ceil(base * (1 + pct));
    return {
      base,
      producao,
      folhas: null,
      detalhe: `rolo +${pct * 100}% = ${producao} un.${extra}`,
    };
  }

  return { base, producao: base, folhas: null, detalhe: `${base} un.${extra}` };
}

/** Atraso: mais de 2 dias úteis após a data do relatório (ajustável aqui). */
export const DIAS_UTEIS_ATRASO = 2;

export function diasUteisDesde(dataISO: string, hoje = new Date()): number {
  const inicio = new Date(dataISO + "T12:00:00");
  let dias = 0;
  const cursor = new Date(inicio);
  while (cursor < hoje) {
    cursor.setDate(cursor.getDate() + 1);
    const dow = cursor.getDay();
    if (dow !== 0 && dow !== 6) dias++;
    if (cursor.toDateString() === hoje.toDateString()) break;
  }
  return dias;
}

export function estaAtrasado(reportDate: string | null): boolean {
  if (!reportDate) return false;
  return diasUteisDesde(reportDate) > DIAS_UTEIS_ATRASO;
}

export function extrairMl(produto: string): number | null {
  const m = produto.match(/(\d+)\s*ml/i);
  return m ? parseInt(m[1], 10) : null;
}

export function formatarData(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso.length <= 10 ? iso + "T12:00:00" : iso);
  return d.toLocaleDateString("pt-BR");
}
