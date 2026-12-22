"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabase, supabaseConfigurado } from "@/lib/supabase";
import { calcularProducao, estaAtrasado, extrairMl, formatarData } from "@/lib/regras";
import type { DayLot, Grafica, ImportItem, Pedido, Profile, TipoImpressao } from "@/lib/tipos";

type Aba = "novos" | "a_enviar" | "enviados";

export default function PainelPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [itens, setItens] = useState<ImportItem[]>([]);
  const [graficas, setGraficas] = useState<Grafica[]>([]);
  const [lotes, setLotes] = useState<DayLot[]>([]);
  const [imagens, setImagens] = useState<Record<string, string>>({});
  const [aba, setAba] = useState<Aba>("a_enviar");
  const [busca, setBusca] = useState("");
  const [fProduto, setFProduto] = useState("");
  const [fGrafica, setFGrafica] = useState("");
  const [fVendedora, setFVendedora] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [mostrarNovo, setMostrarNovo] = useState(false);
  const [mostrarImportar, setMostrarImportar] = useState(false);
  const [mostrarImagens, setMostrarImagens] = useState(false);
  const [mostrarLote, setMostrarLote] = useState(false);

  const isAdmin = profile?.role === "admin";
  const canWrite = profile?.role === "admin" || profile?.role === "vendas";

  const carregar = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) { setCarregando(false); return; }
    const { data: sessao } = await supabase.auth.getSession();
    if (!sessao.session) { router.replace("/login"); return; }

    const userId = sessao.session.user.id;
    const [perfil, peds, its, grafs, lots] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", userId).single(),
      supabase.from("pedidos").select("*").neq("status", "arquivado")
        .order("report_date", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: true }),
      supabase.from("import_items").select("*")
        .in("status", ["candidato", "descartado"])
        .order("created_at", { ascending: true }),
      supabase.from("graficas").select("*").eq("ativo", true).order("nome"),
      supabase.from("day_lots").select("*").order("produto").order("ml"),
    ]);

    if (perfil.data) setProfile(perfil.data as Profile);
    else setProfile({ id: userId, nome: sessao.session.user.email ?? null,
      email: sessao.session.user.email ?? null, role: "visualizacao" });
    if (peds.error) setErro("Erro ao carregar pedidos: " + peds.error.message);
    setPedidos((peds.data ?? []) as Pedido[]);
    setItens((its.data ?? []) as ImportItem[]);
    setGraficas((grafs.data ?? []) as Grafica[]);
    setLotes((lots.data ?? []) as DayLot[]);

    // URLs assinadas das artes (bucket privado)
    const comImagem = ((peds.data ?? []) as Pedido[]).filter((p) => p.imagem_path);
    const urls: Record<string, string> = {};
    await Promise.all(comImagem.map(async (p) => {
      const { data } = await supabase.storage.from("artes")
        .createSignedUrl(p.imagem_path!, 3600);
      if (data?.signedUrl) urls[p.id] = data.signedUrl;
    }));
    setImagens(urls);
    setCarregando(false);
  }, [router]);

  useEffect(() => { carregar(); }, [carregar]);

  async function sair() {
    await getSupabase()?.auth.signOut();
    router.replace("/login");
  }

  // ---------- Novos: aprovar / rejeitar (só admin) ----------
  async function aprovar(item: ImportItem) {
    const supabase = getSupabase(); if (!supabase) return;
    const { data: pedido, error } = await supabase.from("pedidos").insert({
      cliente: item.cliente, produto: item.produto,
      ml: item.ml ?? extrairMl(item.produto), quantidade: item.quantidade,
      vendedora: item.vendedora, marca: item.marca,
      report_date: item.report_date, origem: "salesforce",
    }).select().single();
    if (error) { setErro(error.message); return; }
    await supabase.from("import_items")
      .update({ status: "aprovado", pedido_id: pedido.id }).eq("id", item.id);
    carregar();
  }

  async function rejeitar(item: ImportItem) {
    const supabase = getSupabase(); if (!supabase) return;
    await supabase.from("import_items").update({ status: "rejeitado" }).eq("id", item.id);
    carregar();
  }

  // ---------- Pedidos ----------
  async function atualizarPedido(id: string, campos: Partial<Pedido>) {
    const supabase = getSupabase(); if (!supabase) return;
    const { error } = await supabase.from("pedidos").update(campos).eq("id", id);
    if (error) { setErro(error.message); return; }
    carregar();
  }

  function loteDoDia(p: Pedido): string | null {
    const base = p.produto.replace(/\d+\s*ml/i, "").replace(/personalizado|exclusivo/gi, "").trim();
    const lote = lotes.find((l) => l.ml === p.ml &&
      base.toLowerCase().includes(l.produto.toLowerCase()));
    return lote?.lote ?? null;
  }

  async function marcarEnviado(p: Pedido) {
    const avisos: string[] = [];
    if (!p.imagem_path) avisos.push("sem imagem da arte");
    if (!p.grafica_id) avisos.push("sem gráfica");
    if (!p.tipo_impressao) avisos.push("sem tipo de impressão");
    if (p.tipo_impressao === "a3" && !(p.lote ?? loteDoDia(p))) avisos.push("A3 sem lote do dia");
    if (avisos.length && !confirm(`Conferência: ${avisos.join(", ")}. Marcar enviado mesmo assim?`)) return;
    await atualizarPedido(p.id, {
      status: "enviado", sent_at: new Date().toISOString(),
      lote: p.tipo_impressao === "a3" ? (p.lote ?? loteDoDia(p)) : null,
    });
  }

  async function subirImagem(p: Pedido, arquivo: File) {
    const supabase = getSupabase(); if (!supabase) return;
    const ext = arquivo.name.split(".").pop() ?? "png";
    const path = `${p.id}/${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from("artes").upload(path, arquivo);
    if (error) { setErro("Erro no upload: " + error.message); return; }
    await atualizarPedido(p.id, { imagem_path: path });
  }

  // ---------- Exportar CSV (todos) ----------
  async function exportarCsv() {
    const supabase = getSupabase(); if (!supabase) return;
    const { data, error } = await supabase.from("pedidos").select("*")
      .order("report_date", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: true });
    if (error) { setErro("Erro ao exportar CSV: " + error.message); return; }
    const todos = (data ?? []) as Pedido[];
    const esc = (v: string | number | null | undefined) => {
      const t = v === null || v === undefined ? "" : String(v);
      return /[";\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const cab = ["Cliente","Marca","Vendedora","Produto","ml","Quantidade","Produção","Status","Gráfica","Tipo de impressão","Lote","Data do relatório","Enviado em"];
    const linhas = todos.map((ped) => [
      ped.cliente, ped.marca, ped.vendedora, ped.produto, ped.ml, ped.quantidade,
      calcularProducao(ped.quantidade, ped.tipo_impressao, ped.ml).producao,
      ped.status === "a_enviar" ? "A enviar" : ped.status === "enviado" ? "Enviado" : "Arquivado",
      graficas.find((g) => g.id === ped.grafica_id)?.nome ?? "",
      ped.tipo_impressao === "a3" ? "Folha A3" : ped.tipo_impressao === "rolo" ? "Rolo" : "",
      ped.lote, ped.report_date ? formatarData(ped.report_date) : "",
      ped.sent_at ? formatarData(ped.sent_at) : "",
    ].map(esc).join(";"));
    const blob = new Blob(["\uFEFF" + [cab.join(";"), ...linhas].join("\r\n")],
      { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sistema-grafica-pedidos-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ---------- Filtros ----------
  const produtos = useMemo(() => [...new Set(pedidos.map((p) =>
    p.produto.replace(/\d+\s*ml/i, "").replace(/personalizado|exclusivo/gi, "").trim()))].sort(), [pedidos]);
  const vendedoras = useMemo(() => [...new Set(pedidos.map((p) => p.vendedora).filter(Boolean))].sort() as string[], [pedidos]);

  function filtrar<T extends { cliente: string; produto: string; vendedora: string | null }>(lista: T[]): T[] {
    const q = busca.trim().toLowerCase();
    return lista.filter((p) =>
      (!q || p.cliente.toLowerCase().includes(q) || p.produto.toLowerCase().includes(q)) &&
      (!fProduto || p.produto.toLowerCase().includes(fProduto.toLowerCase())) &&
      (!fVendedora || p.vendedora === fVendedora));
  }

  const candidatos = filtrar(itens.filter((i) => i.status === "candidato"));
  const descartados = itens.filter((i) => i.status === "descartado");
  const aEnviar = filtrar(pedidos.filter((p) => p.status === "a_enviar"))
    .filter((p) => !fGrafica || p.grafica_id === fGrafica);
  const enviados = filtrar(pedidos.filter((p) => p.status === "enviado"))
    .filter((p) => !fGrafica || p.grafica_id === fGrafica);
  const atrasados = pedidos.filter((p) => p.status === "a_enviar" && estaAtrasado(p.report_date));
  const unidadesAEnviar = pedidos.filter((p) => p.status === "a_enviar")
    .reduce((s, p) => s + p.quantidade, 0);

  if (!supabaseConfigurado) {
    return (
      <div className="container">
        <h1>Sistema Gráfica</h1>
        <div className="aviso">
          <b>Sistema ainda não configurado.</b><br />
          Faltam as variáveis <code>NEXT_PUBLIC_SUPABASE_URL</code> e{" "}
          <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code>. Veja o passo a passo no README.
        </div>
      </div>
    );
  }

  if (carregando) return <div className="container"><p>Carregando...</p></div>;

  return (
    <>
      <header className="topo">
        <h1>Sistema Gráfica</h1>
        <span style={{ color: "var(--muted)", fontSize: 14 }}>
          {profile?.nome ?? profile?.email} · {profile?.role}
        </span>
        <div className="spacer" />
        <span className="acoes-topo" style={{ display: "flex", gap: 8 }}>
          <button onClick={sair}>Sair</button>
        </span>
      </header>

      <main className="container">
        {erro && <div className="erro">{erro}</div>}

        <section className="barra-acoes">
          {canWrite && (
            <button className="primario" onClick={() => setMostrarNovo(!mostrarNovo)}>+ Novo pedido</button>
          )}
          {isAdmin && (
            <button className="primario" onClick={() => setMostrarImportar(!mostrarImportar)}>Importar relatório</button>
          )}
          {canWrite && (
            <button className="primario" onClick={() => setMostrarImagens(!mostrarImagens)}>Adicionar imagens</button>
          )}
          <button className="primario" onClick={() => window.print()}>Gerar PDF</button>
          <button onClick={exportarCsv}>Exportar CSV (todos)</button>
        </section>

        {mostrarNovo && canWrite && (
          <FormularioPedido graficas={graficas}
            onSalvo={() => { setMostrarNovo(false); setAba("a_enviar"); carregar(); }} />
        )}
        {mostrarImportar && isAdmin && (
          <ImportarRelatorio onImportado={() => { setMostrarImportar(false); setAba("novos"); carregar(); }} />
        )}
        {mostrarImagens && canWrite && (
          <AdicionarImagens pedidos={pedidos}
            onConcluido={() => { setMostrarImagens(false); carregar(); }} />
        )}

        <section className="resumo">
          <div className="caixa atrasado"><b>{atrasados.length}</b><span>Atrasados</span></div>
          <div className="caixa"><b>{pedidos.filter((p) => p.status === "a_enviar").length}</b><span>A enviar</span></div>
          <div className="caixa"><b>{itens.filter((i) => i.status === "candidato").length}</b><span>Novos p/ conferir</span></div>
          <div className="caixa"><b>{pedidos.filter((p) => p.status === "enviado").length}</b><span>Enviados</span></div>
          <div className="caixa"><b>{unidadesAEnviar.toLocaleString("pt-BR")}</b><span>Unidades a enviar</span></div>
        </section>

        <h2 style={{ fontSize: 16, margin: "8px 0 0" }}>Lotes do dia</h2>
        <section className="lotes">
          {lotes.filter((l) => !l.hidden).map((l) => (
            <div className="lote" key={l.id}>
              <b>{l.produto} {l.ml} ml</b>
              Lote {l.lote}
              {isAdmin && (
                <> · <a href="#" onClick={(e) => { e.preventDefault();
                  getSupabase()?.from("day_lots").update({ hidden: true }).eq("id", l.id).then(carregar);
                }}>esconder</a></>
              )}
            </div>
          ))}
          {lotes.filter((l) => !l.hidden).length === 0 &&
            <span style={{ color: "var(--muted)", fontSize: 14 }}>Nenhum lote cadastrado.</span>}
          {isAdmin && <button onClick={() => setMostrarLote(!mostrarLote)}>+ Cadastrar lote</button>}
        </section>
        {mostrarLote && isAdmin && <FormularioLote onSalvo={() => { setMostrarLote(false); carregar(); }} />}
        {lotes.some((l) => l.hidden) && (
          <p style={{ fontSize: 13, color: "var(--muted)" }}>
            Lotes escondidos: {lotes.filter((l) => l.hidden).map((l) => `${l.produto} ${l.ml}ml (${l.lote})`).join(" · ")}
            {isAdmin && <> — recadastre o lote para ele voltar ao topo.</>}
          </p>
        )}

        <nav className="abas">
          <button className={aba === "novos" ? "ativa" : ""} onClick={() => setAba("novos")}>
            Novos ({itens.filter((i) => i.status === "candidato").length})
          </button>
          <button className={aba === "a_enviar" ? "ativa" : ""} onClick={() => setAba("a_enviar")}>
            A enviar ({pedidos.filter((p) => p.status === "a_enviar").length})
          </button>
          <button className={aba === "enviados" ? "ativa" : ""} onClick={() => setAba("enviados")}>
            Enviados ({pedidos.filter((p) => p.status === "enviado").length})
          </button>
        </nav>

        <section className="filtros">
          <input placeholder="Buscar cliente ou produto..." value={busca}
            onChange={(e) => setBusca(e.target.value)} />
          <select value={fProduto} onChange={(e) => setFProduto(e.target.value)}>
            <option value="">Produto: todos</option>
            {produtos.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select value={fGrafica} onChange={(e) => setFGrafica(e.target.value)}>
            <option value="">Gráfica: todas</option>
            {graficas.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}
          </select>
          <select value={fVendedora} onChange={(e) => setFVendedora(e.target.value)}>
            <option value="">Vendedora: todas</option>
            {vendedoras.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <button onClick={() => { setBusca(""); setFProduto(""); setFGrafica(""); setFVendedora(""); }}>
            Limpar
          </button>
        </section>

        {aba === "novos" && (
          <>
            {candidatos.length === 0 && <p className="vazio">Nenhum candidato aguardando conferência.</p>}
            <div className="grade">
              {candidatos.map((item) => (
                <article className="card" key={item.id}>
                  <h3>{item.cliente}</h3>
                  <div className="meta">
                    {item.possible_duplicate && <span className="selo amarelo">possível duplicado</span>}
                    <br /><b>{item.produto}</b>
                    <br />Quantidade: <b>{item.quantidade.toLocaleString("pt-BR")}</b>
                    {" · "}Produção: {calcularProducao(item.quantidade, null, item.ml).detalhe}
                    {item.vendedora && <><br />Vendedora: {item.vendedora}</>}
                    <br />Relatório: {formatarData(item.report_date)}
                  </div>
                  {isAdmin ? (
                    <div className="acoes">
                      <button className="verde" onClick={() => aprovar(item)}>Aprovar → A enviar</button>
                      <button className="perigo" onClick={() => rejeitar(item)}>Rejeitar</button>
                    </div>
                  ) : (
                    <p className="meta">Aguardando aprovação do admin.</p>
                  )}
                </article>
              ))}
            </div>
            {descartados.length > 0 && (
              <>
                <h2 style={{ fontSize: 16, marginTop: 28 }}>Descartados na importação ({descartados.length})</h2>
                <div className="grade">
                  {descartados.map((item) => (
                    <article className="card" key={item.id} style={{ opacity: 0.75 }}>
                      <h3>{item.cliente}</h3>
                      <div className="meta">
                        <span className="selo cinza">descartado</span>
                        <br />{item.produto} · {item.quantidade.toLocaleString("pt-BR")} un.
                        {item.discard_reason && <><br />Motivo: {item.discard_reason}</>}
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {aba !== "novos" && (
          <>
            {(aba === "a_enviar" ? aEnviar : enviados).length === 0 &&
              <p className="vazio">Nenhum pedido aqui com esse filtro.</p>}
            <div className="grade">
              {(aba === "a_enviar" ? aEnviar : enviados).map((p) => {
                const prod = calcularProducao(p.quantidade, p.tipo_impressao, p.ml);
                const atrasado = p.status === "a_enviar" && estaAtrasado(p.report_date);
                const grafica = graficas.find((g) => g.id === p.grafica_id);
                return (
                  <article className={`card${atrasado ? " atrasado" : ""}`} key={p.id}>
                    {imagens[p.id]
                      ? <img className="arte" src={imagens[p.id]} alt={`Arte de ${p.cliente}`} />
                      : <div className="sem-arte">sem imagem da arte</div>}
                    <h3>{p.cliente}</h3>
                    <div className="meta">
                      {atrasado && <span className="selo vermelho">atrasado</span>}
                      {p.urgente && <span className="selo amarelo">urgente</span>}
                      {p.status === "enviado" && <span className="selo verde">enviado</span>}
                      <br /><b>{p.produto}</b>
                      <br />Pedido: <b>{p.quantidade.toLocaleString("pt-BR")} un.</b>
                      {" · "}Produção: <b>{prod.producao.toLocaleString("pt-BR")} un.</b> ({prod.detalhe})
                      {p.vendedora && <><br />Vendedora: {p.vendedora}</>}
                      <br />Relatório: {formatarData(p.report_date)}
                      {p.prazo && <> · Prazo: {formatarData(p.prazo)}</>}
                      <br />Gráfica: {grafica ? <u>{grafica.nome}</u> : "—"}
                      {" · "}{p.tipo_impressao === "a3"
                        ? `Folha A3 · lote ${p.lote ?? loteDoDia(p) ?? "(cadastrar lote do dia)"}`
                        : p.tipo_impressao === "rolo" ? "Rolo · sem lote" : "impressão não definida"}
                      {p.sent_at && <><br />Enviado em: {formatarData(p.sent_at)}</>}
                      {p.observacao && <><br />{p.observacao}</>}
                    </div>

                    {canWrite && p.status === "a_enviar" && (
                      <>
                        <div className="acoes">
                          <select value={p.grafica_id ?? ""}
                            onChange={(e) => atualizarPedido(p.id, { grafica_id: e.target.value || null })}>
                            <option value="">Gráfica...</option>
                            {graficas.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}
                          </select>
                          <select value={p.tipo_impressao ?? ""}
                            onChange={(e) => atualizarPedido(p.id, {
                              tipo_impressao: (e.target.value || null) as TipoImpressao | null,
                              lote: e.target.value === "rolo" ? null : p.lote,
                            })}>
                            <option value="">Impressão...</option>
                            <option value="a3">Folha A3 (com lote)</option>
                            <option value="rolo">Rolo (sem lote)</option>
                          </select>
                        </div>
                        <div className="acoes">
                          <label style={{ flex: 1, margin: 0 }}>
                            <span className="selo cinza" style={{ cursor: "pointer", padding: "7px 12px", fontSize: 13 }}>
                              {p.imagem_path ? "Trocar imagem da arte" : "Subir imagem da arte"}
                            </span>
                            <input type="file" accept="image/*" style={{ display: "none" }}
                              onChange={(e) => { const f = e.target.files?.[0]; if (f) subirImagem(p, f); }} />
                          </label>
                          {isAdmin && (
                            <button className="verde" onClick={() => marcarEnviado(p)}>
                              Marcar enviado
                            </button>
                          )}
                        </div>
                      </>
                    )}
                    {isAdmin && p.status === "enviado" && (
                      <div className="acoes">
                        <button onClick={() => atualizarPedido(p.id, { status: "a_enviar", sent_at: null })}>
                          Desfazer envio
                        </button>
                        <button onClick={() => atualizarPedido(p.id, { status: "arquivado" })}>
                          Arquivar
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </>
        )}
      </main>
    </>
  );
}

function FormularioPedido({ graficas, onSalvo }: { graficas: Grafica[]; onSalvo: () => void }) {
  const [cliente, setCliente] = useState("");
  const [produto, setProduto] = useState("");
  const [quantidade, setQuantidade] = useState("");
  const [vendedora, setVendedora] = useState("");
  const [graficaId, setGraficaId] = useState("");
  const [tipo, setTipo] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    const supabase = getSupabase(); if (!supabase) return;
    const { error } = await supabase.from("pedidos").insert({
      cliente, produto, ml: extrairMl(produto),
      quantidade: parseInt(quantidade, 10), vendedora: vendedora || null,
      grafica_id: graficaId || null,
      tipo_impressao: (tipo || null) as TipoImpressao | null,
      origem: "manual",
    });
    if (error) { setErro(error.message); return; }
    onSalvo();
  }

  return (
    <form className="formulario" onSubmit={salvar}>
      <h2 style={{ marginTop: 0, fontSize: 16 }}>Novo pedido manual</h2>
      <div className="campos">
        <div><label>Cliente</label>
          <input required value={cliente} onChange={(e) => setCliente(e.target.value)} /></div>
        <div><label>Produto (com ml, ex.: Limpa Lentes Personalizado 30ml)</label>
          <input required value={produto} onChange={(e) => setProduto(e.target.value)} /></div>
        <div><label>Quantidade</label>
          <input required type="number" min="1" value={quantidade}
            onChange={(e) => setQuantidade(e.target.value)} /></div>
        <div><label>Vendedora</label>
          <input value={vendedora} onChange={(e) => setVendedora(e.target.value)} /></div>
        <div><label>Gráfica</label>
          <select value={graficaId} onChange={(e) => setGraficaId(e.target.value)}>
            <option value="">Definir depois</option>
            {graficas.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}
          </select></div>
        <div><label>Impressão</label>
          <select value={tipo} onChange={(e) => setTipo(e.target.value)}>
            <option value="">Definir depois</option>
            <option value="a3">Folha A3 (com lote)</option>
            <option value="rolo">Rolo (sem lote)</option>
          </select></div>
      </div>
      {erro && <div className="erro">{erro}</div>}
      <button className="primario" type="submit">Cadastrar em A enviar</button>
    </form>
  );
}

function FormularioLote({ onSalvo }: { onSalvo: () => void }) {
  const [produto, setProduto] = useState("Limpa Lentes");
  const [ml, setMl] = useState("30");
  const [lote, setLote] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    const supabase = getSupabase(); if (!supabase) return;
    const { error } = await supabase.from("day_lots").upsert(
      { produto, ml: parseInt(ml, 10), lote, hidden: false },
      { onConflict: "produto,ml" });
    if (error) { setErro(error.message); return; }
    onSalvo();
  }

  return (
    <form className="formulario" onSubmit={salvar}>
      <h2 style={{ marginTop: 0, fontSize: 16 }}>Lote do dia</h2>
      <div className="campos">
        <div><label>Produto</label>
          <input required value={produto} onChange={(e) => setProduto(e.target.value)} /></div>
        <div><label>ml</label>
          <select value={ml} onChange={(e) => setMl(e.target.value)}>
            <option value="30">30 ml</option>
            <option value="60">60 ml</option>
            <option value="150">150 ml</option>
            <option value="500">500 ml</option>
          </select></div>
        <div><label>Lote da fábrica</label>
          <input required value={lote} onChange={(e) => setLote(e.target.value)} /></div>
      </div>
      {erro && <div className="erro">{erro}</div>}
      <button className="primario" type="submit">Salvar lote</button>
    </form>
  );
}

// ================= Importar relatório Salesforce =================

const MARCAS_EXCLUIDAS = [
  "de outro mundo", "nossa marca", "premium", "braawo", "de outra house",
  "villa belle", "me use para limpar seu vinil", "look spray lab",
];
const STATUS_FECHADOS = ["negocio fechado", "fechado e ganho", "fechado"];

function normalizar(t: string): string {
  return t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

interface LinhaRelatorio {
  cliente: string; marca: string | null; vendedora: string | null;
  produto: string; quantidade: number; status: string;
}

function dividirLinha(linha: string): string[] {
  const sep = linha.includes("\t") ? "\t"
    : linha.includes("|") ? "|"
    : (linha.match(/;/g)?.length ?? 0) >= 3 ? ";"
    : ",";
  // divisão simples respeitando aspas duplas
  const partes: string[] = [];
  let atual = "", dentroAspas = false;
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i];
    if (c === '"') {
      if (dentroAspas && linha[i + 1] === '"') { atual += '"'; i++; }
      else dentroAspas = !dentroAspas;
    } else if (c === sep && !dentroAspas) { partes.push(atual.trim()); atual = ""; }
    else atual += c;
  }
  partes.push(atual.trim());
  return partes;
}

function analisarRelatorio(texto: string): { linhas: LinhaRelatorio[]; erro?: string } {
  const brutas = texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (brutas.length < 2) return { linhas: [], erro: "Cole o relatório com a linha de cabeçalho e pelo menos um registro." };
  const cab = dividirLinha(brutas[0]).map(normalizar);
  const idx = (...nomes: string[]) => cab.findIndex((c) => nomes.some((n) => c.includes(n)));
  const iCliente = idx("cliente", "oportunidade", "conta");
  const iMarca = idx("marca", "grupo");
  const iVendedora = idx("vendedor", "proprietario", "responsavel");
  const iProduto = idx("produto");
  const iQtd = idx("quantidade", "qtd", "unidades");
  const iStatus = idx("status", "fase", "etapa", "estagio");
  if (iCliente < 0 || iProduto < 0 || iQtd < 0 || iStatus < 0) {
    return { linhas: [], erro: "Não achei as colunas Cliente/Oportunidade, Produto, Quantidade e Status/Fase no cabeçalho. Confira o formato abaixo." };
  }
  const linhas: LinhaRelatorio[] = [];
  for (const bruta of brutas.slice(1)) {
    const c = dividirLinha(bruta);
    if (c.length <= Math.max(iCliente, iProduto, iQtd, iStatus)) continue;
    const qtd = parseInt(c[iQtd].replace(/\D/g, ""), 10);
    if (!c[iCliente] || Number.isNaN(qtd)) continue;
    linhas.push({
      cliente: c[iCliente],
      marca: iMarca >= 0 && c[iMarca] ? c[iMarca] : null,
      vendedora: iVendedora >= 0 && c[iVendedora] ? c[iVendedora] : null,
      produto: c[iProduto] ?? "",
      quantidade: qtd,
      status: c[iStatus] ?? "",
    });
  }
  if (!linhas.length) return { linhas, erro: "Nenhum registro válido encontrado nas linhas coladas." };
  return { linhas };
}

function classificar(l: LinhaRelatorio): { status: "candidato" | "descartado"; motivo: string | null } {
  const marca = normalizar(l.marca ?? "");
  const produto = normalizar(l.produto);
  const status = normalizar(l.status);
  const motivos: string[] = [];
  if (!STATUS_FECHADOS.some((s) => status === s || status.startsWith(s)))
    motivos.push(`Status não fechado (${l.status || "não informado"})`);
  const marcaExcluida = MARCAS_EXCLUIDAS.find((m) => marca.includes(m) || produto.includes(m));
  if (marcaExcluida) motivos.push(`Marca excluída: ${l.marca ?? marcaExcluida}`);
  if (!l.produto.trim() || produto === "nao informado" || produto === "sem produto")
    motivos.push("Produto não informado");
  else if (/\blenco\b/.test(produto))
    motivos.push(produto.includes("com lenco") ? "Produto com lenço" : "Produto lenço");
  return motivos.length
    ? { status: "descartado", motivo: motivos.join(" e ") }
    : { status: "candidato", motivo: null };
}

function ImportarRelatorio({ onImportado }: { onImportado: () => void }) {
  const [dataRelatorio, setDataRelatorio] = useState(new Date().toISOString().slice(0, 10));
  const [texto, setTexto] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [resumo, setResumo] = useState<string | null>(null);
  const [importando, setImportando] = useState(false);

  async function lerArquivo(f: File) {
    setTexto(await f.text());
  }

  async function importar() {
    const supabase = getSupabase(); if (!supabase) return;
    setErro(null); setResumo(null);
    const { linhas, erro: erroAnalise } = analisarRelatorio(texto);
    if (erroAnalise) { setErro(erroAnalise); return; }
    setImportando(true);
    try {
      // lote do dia (reusa se já existir, para não duplicar a importação)
      let { data: batch } = await supabase.from("import_batches").select("*")
        .eq("report_date", dataRelatorio).eq("source", "salesforce").maybeSingle();
      if (!batch) {
        const ins = await supabase.from("import_batches")
          .insert({ report_date: dataRelatorio, source: "salesforce", total_records: linhas.length })
          .select().single();
        if (ins.error) throw new Error(ins.error.message);
        batch = ins.data;
      }
      // deduplicação contra itens já importados e pedidos existentes
      const [{ data: itensExistentes }, { data: pedidosExistentes }] = await Promise.all([
        supabase.from("import_items").select("cliente, produto, quantidade, report_date"),
        supabase.from("pedidos").select("cliente, produto, quantidade, report_date"),
      ]);
      const chave = (c: string, p: string, q: number, d: string | null) =>
        `${normalizar(c)}|${normalizar(p)}|${q}|${d ?? ""}`;
      const jaImportados = new Set((itensExistentes ?? []).map((i) =>
        chave(i.cliente, i.produto, i.quantidade, i.report_date)));
      const jaPedidos = new Set((pedidosExistentes ?? []).map((p) =>
        chave(p.cliente, p.produto, p.quantidade, p.report_date)));
      const pedidoParecido = new Set((pedidosExistentes ?? []).map((p) =>
        `${normalizar(p.cliente)}|${normalizar(p.produto)}|${p.quantidade}`));

      let candidatos = 0, descartados = 0, duplicados = 0;
      const novos = [];
      for (const l of linhas) {
        const k = chave(l.cliente, l.produto, l.quantidade, dataRelatorio);
        if (jaImportados.has(k) || jaPedidos.has(k)) { duplicados++; continue; }
        jaImportados.add(k);
        const c = classificar(l);
        if (c.status === "candidato") candidatos++; else descartados++;
        novos.push({
          batch_id: batch.id, cliente: l.cliente, produto: l.produto,
          ml: extrairMl(l.produto), quantidade: l.quantidade,
          vendedora: l.vendedora, marca: l.marca, status: c.status,
          discard_reason: c.motivo, report_date: dataRelatorio,
          possible_duplicate: c.status === "candidato" &&
            pedidoParecido.has(`${normalizar(l.cliente)}|${normalizar(l.produto)}|${l.quantidade}`),
        });
      }
      if (novos.length) {
        const { error } = await supabase.from("import_items").insert(novos);
        if (error) throw new Error(error.message);
      }
      await supabase.from("import_batches")
        .update({ total_records: (batch.total_records ?? 0) + novos.length })
        .eq("id", batch.id);
      setResumo(`Importado: ${candidatos} candidato(s) em Novos, ${descartados} descartado(s) com motivo, ${duplicados} já existia(m) e foi(ram) ignorado(s).`);
      setTimeout(onImportado, 1600);
    } catch (e) {
      setErro("Erro ao importar: " + (e instanceof Error ? e.message : String(e)) +
        " — se for erro de permissão (RLS), rode o supabase/schema.sql atualizado no SQL Editor.");
    } finally {
      setImportando(false);
    }
  }

  return (
    <section className="formulario">
      <h2 style={{ marginTop: 0, fontSize: 16 }}>Importar relatório Salesforce</h2>
      <p style={{ fontSize: 13, color: "var(--muted)", lineHeight: 1.5 }}>
        Cole a tabela do relatório (ou envie um arquivo .txt/.csv). Formato esperado:
        primeira linha de <b>cabeçalho</b> com colunas de Cliente/Oportunidade, Marca/Grupo,
        Vendedor(a), Produto, Quantidade e Status/Fase, separadas por tabulação, ponto e
        vírgula, vírgula ou |. Só <b>Negócio Fechado / Fechado / Fechado e Ganho</b> vira
        candidato em Novos; marcas excluídas, produto não informado e lenço (incl. com
        lenço) entram como descartados com o motivo. Registros repetidos são ignorados.
      </p>
      <div className="campos">
        <div><label>Data do relatório</label>
          <input type="date" required value={dataRelatorio}
            onChange={(e) => setDataRelatorio(e.target.value)} /></div>
        <div><label>Arquivo .txt/.csv (opcional)</label>
          <input type="file" accept=".txt,.csv,text/plain,text/csv"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) lerArquivo(f); }} /></div>
      </div>
      <label>Texto do relatório</label>
      <textarea rows={8} value={texto} onChange={(e) => setTexto(e.target.value)}
        placeholder={"Cliente\tMarca\tVendedora\tProduto\tQuantidade\tStatus\nÓtica Exemplo\tEXEMPLO\tKeila Lima\tLIMPA LENTES PERSONALIZADO 30ML\t200\tNegócio Fechado"} />
      {erro && <div className="erro">{erro}</div>}
      {resumo && <div className="aviso">{resumo}</div>}
      <button className="primario" style={{ marginTop: 12 }} disabled={importando || !texto.trim()}
        onClick={importar}>
        {importando ? "Importando..." : "Importar para Novos"}
      </button>
    </section>
  );
}

// ================= Adicionar imagens em lote =================

interface ArquivoImagem { arquivo: File; pedidoId: string; automatico: boolean; }

function sugerirPedido(nomeArquivo: string, pedidos: Pedido[]): string {
  const base = normalizar(nomeArquivo.replace(/\.[^.]+$/, ""));
  if (!base) return "";
  const candidatos = pedidos.filter((p) => {
    const cliente = normalizar(p.cliente);
    return cliente && (base.includes(cliente) || cliente.includes(base));
  });
  // só sugere quando é inequívoco; senão, escolha manual
  return candidatos.length === 1 ? candidatos[0].id : "";
}

function AdicionarImagens({ pedidos, onConcluido }:
  { pedidos: Pedido[]; onConcluido: () => void }) {
  const [arquivos, setArquivos] = useState<ArquivoImagem[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [resumo, setResumo] = useState<string | null>(null);
  const [subindo, setSubindo] = useState(false);
  const ordenados = [...pedidos].sort((a, b) => a.cliente.localeCompare(b.cliente, "pt-BR"));

  function escolher(lista: FileList | null) {
    if (!lista) return;
    setErro(null); setResumo(null);
    setArquivos([...lista].map((arquivo) => {
      const pedidoId = sugerirPedido(arquivo.name, pedidos);
      return { arquivo, pedidoId, automatico: Boolean(pedidoId) };
    }));
  }

  async function subir() {
    const supabase = getSupabase(); if (!supabase) return;
    const escolhidos = arquivos.filter((a) => a.pedidoId);
    if (!escolhidos.length) { setErro("Escolha o pedido de pelo menos uma imagem."); return; }
    setSubindo(true); setErro(null);
    let ok = 0; const falhas: string[] = [];
    for (const a of escolhidos) {
      const ext = a.arquivo.name.split(".").pop() ?? "png";
      const path = `${a.pedidoId}/${Date.now()}-${ok}.${ext}`;
      const up = await supabase.storage.from("artes").upload(path, a.arquivo);
      if (up.error) { falhas.push(`${a.arquivo.name}: ${up.error.message}`); continue; }
      const upd = await supabase.from("pedidos").update({ imagem_path: path }).eq("id", a.pedidoId);
      if (upd.error) { falhas.push(`${a.arquivo.name}: ${upd.error.message}`); continue; }
      ok++;
    }
    setSubindo(false);
    if (falhas.length) setErro("Falhas: " + falhas.join(" · "));
    setResumo(`${ok} imagem(ns) enviada(s) e ligada(s) ao pedido.`);
    if (ok && !falhas.length) setTimeout(onConcluido, 1400);
  }

  return (
    <section className="formulario">
      <h2 style={{ marginTop: 0, fontSize: 16 }}>Adicionar imagens das artes</h2>
      <p style={{ fontSize: 13, color: "var(--muted)", lineHeight: 1.5 }}>
        Selecione vários arquivos de uma vez. Quando o nome do arquivo contém o nome do
        cliente (sem importar acento/caixa) e só um pedido combina, ele já vem sugerido —
        confira a correspondência antes de enviar. Sem combinação clara, escolha o pedido
        manualmente; nada é ligado sozinho no escuro.
      </p>
      <input type="file" accept="image/*" multiple
        onChange={(e) => escolher(e.target.files)} />
      {arquivos.length > 0 && (
        <div style={{ marginTop: 14, display: "grid", gap: 8 }}>
          {arquivos.map((a, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, alignItems: "center" }}>
              <span style={{ fontSize: 13 }}>
                {a.arquivo.name}{" "}
                {a.automatico
                  ? <span className="selo verde">sugerido pelo nome</span>
                  : <span className="selo amarelo">escolha o pedido</span>}
              </span>
              <select value={a.pedidoId} onChange={(e) => {
                const copia = [...arquivos];
                copia[i] = { ...copia[i], pedidoId: e.target.value, automatico: false };
                setArquivos(copia);
              }}>
                <option value="">Não enviar / escolher depois</option>
                {ordenados.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.cliente} — {p.produto} ({p.quantidade} un.)
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      )}
      {erro && <div className="erro">{erro}</div>}
      {resumo && <div className="aviso">{resumo}</div>}
      {arquivos.length > 0 && (
        <button className="primario" style={{ marginTop: 12 }} disabled={subindo} onClick={subir}>
          {subindo ? "Enviando..." : `Enviar ${arquivos.filter((a) => a.pedidoId).length} imagem(ns)`}
        </button>
      )}
    </section>
  );
}
