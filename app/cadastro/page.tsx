"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getSupabase, supabaseConfigurado } from "@/lib/supabase";

export default function CadastroPage() {
  const router = useRouter();
  const [nome, setNome] = useState("");
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [confirmar, setConfirmar] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  async function cadastrar(e: React.FormEvent) {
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
    setAviso(null);
    const { data, error } = await supabase.auth.signUp({
      email,
      password: senha,
      options: {
        data: { nome },
        emailRedirectTo: `${window.location.origin}/login`,
      },
    });
    setCarregando(false);
    if (error) {
      setErro(
        error.message.includes("already registered")
          ? "Esse e-mail já tem cadastro. Tente entrar ou recuperar a senha."
          : "Não deu para cadastrar. Confira os dados e tente de novo."
      );
      return;
    }
    if (data.session) {
      router.replace("/");
      return;
    }
    setAviso(
      "Cadastro criado! Enviamos um e-mail de confirmação para você. Confirme pelo link e depois entre com sua senha. Seu acesso começa como somente leitura; o administrador libera seu papel."
    );
  }

  return (
    <div className="login-caixa">
      <h1>Criar conta</h1>
      <p>Cadastre-se com seu e-mail de trabalho e crie sua própria senha.</p>

      {!supabaseConfigurado ? (
        <div className="aviso">
          <b>Sistema ainda não configurado.</b>
          <br />
          Faltam as variáveis do Supabase (veja o README).
        </div>
      ) : aviso ? (
        <>
          <div className="aviso">{aviso}</div>
          <p style={{ marginTop: 16 }}>
            <Link href="/login">Ir para o login</Link>
          </p>
        </>
      ) : (
        <form onSubmit={cadastrar}>
          <div className="campo">
            <label htmlFor="nome">Nome</label>
            <input
              id="nome"
              type="text"
              required
              autoComplete="name"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
            />
          </div>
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
            <label htmlFor="senha">Crie sua senha</label>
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
            {carregando ? "Criando..." : "Criar minha conta"}
          </button>
          <p style={{ marginTop: 16 }}>
            Já tem conta? <Link href="/login">Entrar</Link>
          </p>
        </form>
      )}
    </div>
  );
}
