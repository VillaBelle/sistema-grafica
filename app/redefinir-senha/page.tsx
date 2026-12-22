"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getSupabase, supabaseConfigurado } from "@/lib/supabase";

export default function RedefinirSenhaPage() {
  const router = useRouter();
  const [pronto, setPronto] = useState(false);
  const [senha, setSenha] = useState("");
  const [confirmar, setConfirmar] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) return;
    // O link do e-mail chega com a sessão de recuperação na URL;
    // o cliente do Supabase lê isso automaticamente.
    supabase.auth.getSession().then(({ data }) => {
      setPronto(Boolean(data.session));
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) setPronto(true);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    const supabase = getSupabase();
    if (!supabase) return;
    if (senha.length < 8) {
      setErro("A senha precisa ter pelo menos 8 caracteres.");
      return;
    }
    if (senha !== confirmar) {
      setErro("As senhas não conferem. Confira e tente de novo.");
      return;
    }
    setCarregando(true);
    setErro(null);
    const { error } = await supabase.auth.updateUser({ password: senha });
    setCarregando(false);
    if (error) {
      setErro("Não deu para salvar. O link pode ter expirado; peça um novo no login.");
      return;
    }
    router.replace("/");
  }

  return (
    <div className="login-caixa">
      <h1>Nova senha</h1>
      <p>Defina a nova senha da sua conta.</p>

      {!supabaseConfigurado ? (
        <div className="aviso">
          <b>Sistema ainda não configurado.</b>
        </div>
      ) : !pronto ? (
        <>
          <div className="aviso">
            Abra esta página pelo link que enviamos para o seu e-mail. Se o
            link expirou, peça outro em “Esqueci minha senha” na tela de login.
          </div>
          <p style={{ marginTop: 16 }}>
            <Link href="/login">Voltar para o login</Link>
          </p>
        </>
      ) : (
        <form onSubmit={salvar}>
          <div className="campo">
            <label htmlFor="senha">Nova senha</label>
            <input
              id="senha"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
            />
          </div>
          <div className="campo">
            <label htmlFor="confirmar">Repita a senha</label>
            <input
              id="confirmar"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={confirmar}
              onChange={(e) => setConfirmar(e.target.value)}
            />
          </div>
          {erro && <div className="erro">{erro}</div>}
          <button className="primario" type="submit" disabled={carregando}>
            {carregando ? "Salvando..." : "Salvar nova senha"}
          </button>
        </form>
      )}
    </div>
  );
}
