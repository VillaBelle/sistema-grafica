export type Role = "admin" | "vendas" | "visualizacao";
export type TipoImpressao = "a3" | "rolo";

export interface Profile {
  id: string;
  nome: string | null;
  email: string | null;
  role: Role;
}

export interface Grafica {
  id: string;
  nome: string;
  ativo: boolean;
}

export interface Pedido {
  id: string;
  cliente: string;
  produto: string;
  ml: number | null;
  quantidade: number;
  vendedora: string | null;
  marca: string | null;
  status: "a_enviar" | "enviado" | "arquivado";
  grafica_id: string | null;
  tipo_impressao: TipoImpressao | null;
  lote: string | null;
  imagem_path: string | null;
  report_date: string | null;
  sent_at: string | null;
  urgente: boolean;
  prazo: string | null;
  observacao: string | null;
  origem: string | null;
  created_at: string;
}

export interface ImportItem {
  id: string;
  batch_id: string;
  cliente: string;
  produto: string;
  ml: number | null;
  quantidade: number;
  vendedora: string | null;
  marca: string | null;
  status: "candidato" | "descartado" | "aprovado" | "rejeitado";
  discard_reason: string | null;
  possible_duplicate: boolean;
  report_date: string | null;
  created_at: string;
}

export interface DayLot {
  id: string;
  produto: string;
  ml: number;
  lote: string;
  hidden: boolean;
  updated_at: string;
}
