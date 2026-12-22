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
          <button onClick={() => window.print()}>Gerar PDF (filtro atual)</button>
          <button onClick={sair}>Sair</button>
        </span>
      </header>

      <main className="container">
        {erro && <div className="erro">{erro}</div>}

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
          {canWrite && (
            <button onClick={() => setMostrarNovo(!mostrarNovo)}>+ Novo pedido manual</button>
          )}
        </nav>

        {mostrarNovo && canWrite && (
          <FormularioPedido graficas={graficas}
            onSalvo={() => { setMostrarNovo(false); carregar(); }} />
        )}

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
