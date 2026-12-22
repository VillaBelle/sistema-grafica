"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getSupabase, supabaseConfigurado } from "@/lib/supabase";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  async function entrar(e: React.FormEvent) {
    e.preventDefault();
    const supabase = getSupabase();
    if (!supabase) return;
    setCarregando(true);
    setErro(null);
    const { error } = await supabase.auth.signInWithPassword({ email, password: senha });
    setCarregando(false);
    if (error) {
      setErro("E-mail ou senha incorretos. Confira e tente de novo.");
      return;
    }
    router.replace("/");
  }

  async function esqueciSenha() {
    const supabase = getSupabase();
    if (!supabase) return;
    if (!email) {
      setErro("Preencha seu e-mail acima e clique de novo em “Esqueci minha senha”.");
      return;
    }
    setErro(null);
    await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/redefinir-senha`,
    });
    setAviso("Se esse e-mail tiver cadastro, enviamos um link para você criar uma nova senha.");
  }

  return (
    <div className="login-caixa">
      <h1>Sistema Gráfica</h1>
      <p>Entre com seu e-mail e sua senha.</p>

      {!supabaseConfigurado ? (
        <div className="aviso">
          <b>Sistema ainda não configurado.</b>
          <br />
          Faltam as variáveis <code>NEXT_PUBLIC_SUPABASE_URL</code> e{" "}
          <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> (veja o README). Sem elas
          não dá para entrar.
        </div>
      ) : (
        <form onSubmit={entrar}>
          <div className="campo">
            <label htmlFor="email">E-mail</label>
            <input
              id="email"
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="campo">
            <label htmlFor="senha">Senha</label>
            <input
              id="senha"
              type="password"
              required
              autoComplete="current-password"
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
            />
          </div>
          {erro && <div className="erro">{erro}</div>}
          {aviso && <div className="aviso">{aviso}</div>}
          <button className="primario" type="submit" disabled={carregando}>
            {carregando ? "Entrando..." : "Entrar"}
          </button>
          <p style={{ marginTop: 16 }}>
            Ainda não tem conta? <Link href="/cadastro">Criar minha conta</Link>
            <br />
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                esqueciSenha();
              }}
            >
              Esqueci minha senha
            </a>
          </p>
        </form>
      )}
    </div>
  );
}
