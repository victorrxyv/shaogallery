// A chave fica em scripts/config.js, que não vai para o Git: na publicação ele é
// criado a partir do segredo FIREBASE_API_KEY (veja o README).
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.12.0/firebase-app.js";
import {
  getAuth,
  connectAuthEmulator,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  deleteUser,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.12.0/firebase-auth.js";
import {
  getFirestore,
  connectFirestoreEmulator,
  collection,
  addDoc,
  onSnapshot,
  query,
  where,
  getDocs,
  getDoc,
  Bytes,
  orderBy,
  serverTimestamp,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  arrayUnion,
  arrayRemove,
  deleteField
} from "https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js";

// Projeto do Firebase do Shaogallery (shaogalerry-ced4b). Os dados do banco
// são protegidos pelas regras (firestore.rules).
// Sem o config.js (cópia baixada do GitHub, por exemplo) o app não teria como iniciar:
// avisa na tela em vez de ficar parado no logo
async function lerChave() {
  try {
    return (await import("./config.js?v=20261223zc")).FIREBASE_API_KEY;
  } catch (erro) {
    console.error("Não foi possível carregar scripts/config.js:", erro);
    const tela = document.getElementById("tela-inicial");
    tela.removeAttribute("aria-hidden");
    tela.classList.add("com-erro");
    tela.append(Object.assign(document.createElement("p"), {
      textContent: "Falta o arquivo scripts/config.js com a chave do Firebase. Copie scripts/config.example.js para scripts/config.js e cole a chave (veja o README)."
    }));
    throw erro;
  }
}

const firebaseConfig = {
  apiKey: await lerChave(),
  authDomain: "shaogalerry-ced4b.firebaseapp.com",
  projectId: "shaogalerry-ced4b",
  storageBucket: "shaogalerry-ced4b.firebasestorage.app",
  messagingSenderId: "1047365181111",
  appId: "1:1047365181111:web:fdf9ffb19e13ebc916b732"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// Testes locais: quando o site é aberto pelo emulador do Firebase
// (firebase emulators:start, porta 15000), usa o Auth e o Firestore locais.
if (location.port === "15000") {
  connectAuthEmulator(auth, `http://${location.hostname}:19099`, { disableWarnings: true });
  connectFirestoreEmulator(db, location.hostname, 18080);
}

const COL_USUARIOS = "ig_usuarios";
const COL_USERNAMES = "ig_usernames"; // nomes já usados, para o cadastro consultar sem login
const COL_POSTS = "ig_posts";
const COL_COMENTARIOS = "ig_comentarios";
const COL_STORIES = "ig_stories";
const COL_REELS = "ig_reels";
const DURACAO_STORY = 24 * 60 * 60 * 1000; // some depois de 24 horas

const LIMITE_LEGENDA = 2200;
const LIMITE_COMENTARIO = 300;
const USERNAME_VALIDO = /^[a-z0-9._]{1,30}$/;
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

// ══════════════════ ESTADO ══════════════════
let meuUid = null;
let perfis = new Map();            // uid → perfil
let posts = [];                    // do mais novo para o mais antigo
let comentariosPorPost = new Map(); // postId → comentários, do mais antigo para o mais novo
let stories = [];                  // das últimas 24 horas, do mais antigo para o mais novo
let reels = [];                    // vídeos, do mais novo para o mais antigo (o vídeo em si é baixado só ao assistir)
let carregouReels = false;
let carregou = { perfis: false, posts: false, comentarios: false };
let erroAoCarregar = false;
let cancelarListeners = [];
let cadastroEmAndamento = false;
let semPerfil = false;              // entrou, mas o perfil não existe (ex.: foi apagado)
let modoAoSair = "login";           // o que a página de login mostra depois de sair
const rascunhos = new Map();       // textos digitados (comentários, pesquisa), que sobrevivem aos redesenhos
const imagens = new Map();         // <img> já decodificadas, para a foto não piscar a cada redesenho
const animacoes = new Map();       // chave → início, para a animação continuar depois de redesenhar

const meuPerfil = () => perfis.get(meuUid);

// ══════════════════ HELPERS DE DOM ══════════════════
// Tudo que vem do usuário entra como texto (textContent/append), nunca como HTML.
function el(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

function icone(classe) {
  const i = el("i", classe);
  i.setAttribute("aria-hidden", "true");
  return i;
}

function botaoIcone(classeIcone, rotulo, aoClicar, classe = "btn-acao") {
  const b = el("button", classe);
  b.type = "button";
  b.title = rotulo;
  b.setAttribute("aria-label", rotulo);
  b.append(icone(classeIcone));
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    aoClicar(e);
  });
  return b;
}

function botaoTexto(texto, classe, aoClicar) {
  const b = el("button", classe, texto);
  b.type = "button";
  b.addEventListener("click", aoClicar);
  return b;
}

function aviso(classeIcone, titulo, texto) {
  const caixa = el("div", "vazio");
  const circulo = el("span", "vazio-icone");
  circulo.append(icone(classeIcone));
  caixa.append(circulo, el("h2", null, titulo));
  if (texto) caixa.append(el("p", null, texto));
  return caixa;
}

function numero(n) {
  return n.toLocaleString("pt-BR");
}

function plural(n, um, varios) {
  return `${numero(n)} ${n === 1 ? um : varios}`;
}

function normalizar(texto) {
  return (texto || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

// Repete uma animação que começou antes do último redesenho, do ponto em que parou
function marcarAnimacao(chave) {
  animacoes.set(chave, performance.now());
}

function aplicarAnimacao(elemento, chave, duracao, classe) {
  const inicio = animacoes.get(chave);
  if (inicio === undefined) return;
  const passou = performance.now() - inicio;
  if (passou >= duracao) {
    animacoes.delete(chave);
    return;
  }
  elemento.classList.add(classe);
  elemento.style.animationDelay = `-${Math.round(passou)}ms`;
}

let timerToast;
function mostrarToast(texto) {
  const toast = document.getElementById("toast");
  toast.textContent = texto;
  toast.classList.add("visivel");
  clearTimeout(timerToast);
  timerToast = setTimeout(() => toast.classList.remove("visivel"), 2500);
}

// ══════════════════ AVATARES E TEMPO ══════════════════
// pessoa = { uid, username, foto }: mostra a foto ou, sem foto, a silhueta cinza
function criarAvatar(pessoa, tamanho = 32) {
  const foto = pessoa?.foto;
  let avatar;
  if (typeof foto === "string" && foto.startsWith("data:image/")) {
    avatar = el("img", "avatar");
    avatar.src = foto;
    avatar.alt = "";
  } else {
    // sem foto: a silhueta padrão (img/sem-foto.jpg)
    avatar = el("img", "avatar avatar-vazio");
    avatar.src = "img/sem-foto.jpg";
    avatar.alt = "";
  }
  avatar.style.setProperty("--tam", tamanho + "px");
  return avatar;
}

function autorDe(uid) {
  const perfil = perfis.get(uid);
  return perfil
    ? { uid, username: perfil.username || "", nome: perfil.nome || "", foto: perfil.foto || null }
    : { uid: null, username: "usuário", nome: "", foto: null };
}

function linkPerfil(uid, conteudo, classe) {
  const e = el(uid && perfis.has(uid) ? "a" : "span", classe);
  if (e.tagName === "A") e.href = "#/u/" + encodeURIComponent(uid);
  e.append(conteudo);
  return e;
}

function tempoCurto(data) {
  const segundos = Math.max(0, Math.floor((Date.now() - data.getTime()) / 1000));
  if (segundos < 60) return "agora";
  if (segundos < 3600) return Math.floor(segundos / 60) + " min";
  if (segundos < 86400) return Math.floor(segundos / 3600) + " h";
  if (segundos < 7 * 86400) return Math.floor(segundos / 86400) + " d";
  if (segundos < 5 * 7 * 86400) return Math.floor(segundos / (7 * 86400)) + " sem";
  const texto = `${data.getDate()} de ${MESES[data.getMonth()]}`;
  return data.getFullYear() === new Date().getFullYear() ? texto : `${texto} de ${data.getFullYear()}`;
}

function criarTempo(timestamp, classe = "tempo") {
  const data = timestamp?.toDate ? timestamp.toDate() : new Date();
  const t = el("time", classe, tempoCurto(data));
  t.dateTime = data.toISOString();
  t.title = data.toLocaleString("pt-BR");
  return t;
}

// ══════════════════ LOGIN / CADASTRO ══════════════════
let modoAtual = "login";

function definirModo(modo) {
  modoAtual = modo;
  const cadastro = modo === "cadastro";
  document.getElementById("campos-cadastro").hidden = !cadastro;
  document.getElementById("login-titulo").textContent = cadastro ? "Crie sua conta" : "Entre na sua conta";
  document.getElementById("login-sub").textContent = cadastro
    ? "Cadastre-se para postar e seguir seus amigos" : "Veja as fotos e os vídeos dos seus amigos";
  document.getElementById("btn-acao").textContent = cadastro ? "Criar conta" : "Entrar";
  document.getElementById("login-trocar-texto").textContent = cadastro ? "Já tem uma conta?" : "Não tem uma conta?";
  document.getElementById("btn-trocar-modo").textContent = cadastro ? "Entrar" : "Criar conta";
  // o navegador sugere uma senha nova no cadastro e a salva no login
  document.getElementById("senha").autocomplete = cadastro ? "new-password" : "current-password";
  mostrarErroLogin("");
  mostrarErroUsername("");
}

// Troca entre entrar e criar conta: o cartão cresce ou encolhe até a altura nova
// enquanto o conteúdo entra de lado (criar conta vem da direita; entrar, da esquerda)
let animacoesLogin = [];
function trocarModo(modo) {
  const cartao = document.querySelector(".login-folha");
  const alturaAntes = cartao.offsetHeight; // no meio de outra troca, parte de onde está
  for (const a of animacoesLogin) a.cancel();
  animacoesLogin = [];
  definirModo(modo);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const tempo = { duration: 340, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };
  const lado = modo === "cadastro" ? 32 : -32;
  animacoesLogin = [
    cartao.animate([{ height: alturaAntes + "px" }, { height: cartao.offsetHeight + "px" }], tempo),
    document.querySelector(".login-corpo").animate(
      [{ opacity: 0, transform: `translateX(${lado}px)` }, { opacity: 1, transform: "none" }], tempo)
  ];
}

function camposDoLogin() {
  return {
    email: document.getElementById("email").value.trim(),
    senha: document.getElementById("senha").value,
    nome: document.getElementById("nome").value.trim().slice(0, 50),
    username: limparUsername(document.getElementById("username").value)
  };
}

// O botão fica sempre aceso: se faltar algo, avisa e leva a pessoa até o campo
function faltaNoLogin(c) {
  if (!c.email) return ["email", "Digite seu email."];
  if (modoAtual === "cadastro" && !c.username) return ["username", "Escolha um nome de usuário."];
  if (!c.senha) return ["senha", "Digite sua senha."];
  return null;
}

function mostrarErroLogin(texto, certo = false) {
  const erro = document.getElementById("login-erro");
  erro.textContent = texto;
  erro.classList.toggle("certo", certo);
  erro.hidden = !texto;
}

// Aviso logo abaixo do nome de usuário, no cadastro
function mostrarErroUsername(texto, focar = true) {
  const erro = document.getElementById("erro-username");
  const input = document.getElementById("username");
  erro.textContent = texto;
  erro.hidden = !texto;
  input.closest(".login-campo").classList.toggle("com-erro", !!texto);
  input.setAttribute("aria-invalid", String(!!texto));
  if (texto && focar) input.focus();
}

const textoIndisponivel = (username) => `O nome de usuário ${username} não está disponível. Escolha outro.`;

// Mensagens do Firebase traduzidas para algo que a pessoa entenda
function mensagemDeErroAuth(e) {
  const mensagens = {
    "auth/invalid-credential": "Email ou senha incorretos. Confira e tente de novo.",
    "auth/wrong-password": "Email ou senha incorretos. Confira e tente de novo.",
    "auth/user-not-found": "Email ou senha incorretos. Confira e tente de novo.",
    "auth/invalid-email": "Esse email não é válido.",
    "auth/email-already-in-use": "Esse email já tem uma conta. Toque em Entrar.",
    "auth/weak-password": "A senha precisa ter pelo menos 6 caracteres.",
    "auth/missing-password": "Digite a senha.",
    "auth/too-many-requests": "Muitas tentativas seguidas. Espere um pouco e tente de novo.",
    "auth/network-request-failed": "Sem conexão com a internet. Tente de novo."
  };
  return mensagens[e?.code] || "Não deu certo. Tente de novo.";
}

function limparUsername(texto) {
  return texto.trim().replace(/^@+/, "").toLowerCase();
}

async function usernameEmUso(username, excetoUid) {
  const snap = await getDocs(query(collection(db, COL_USUARIOS), where("username", "==", username)));
  return snap.docs.some(d => d.id !== excetoUid);
}

// Sem login só dá para perguntar por um nome de cada vez. Se a consulta falhar, o nome ainda é
// conferido depois de tocar em Criar conta
async function nomeReservado(username) {
  if (!USERNAME_VALIDO.test(username)) return false;
  try {
    return (await getDoc(doc(db, COL_USERNAMES, username))).exists();
  } catch (e) {
    console.warn("Não deu para consultar o nome de usuário:", e?.code || e);
    return false;
  }
}

// Enquanto a pessoa digita: espera uma pausa curta e avisa se o nome já é de alguém
let esperaUsername;
function conferirUsernameDigitado() {
  mostrarErroUsername("");
  clearTimeout(esperaUsername);
  esperaUsername = setTimeout(async () => {
    const username = camposDoLogin().username;
    const reservado = await nomeReservado(username);
    // a pessoa pode ter mudado o texto (ou de tela) enquanto a resposta vinha
    if (reservado && modoAtual === "cadastro" && !cadastroEmAndamento && camposDoLogin().username === username) {
      mostrarErroUsername(textoIndisponivel(username), false);
    }
  }, 350);
}

// Deixa a lista de nomes igual aos perfis (contas antigas, nomes trocados)
async function sincronizarNomes() {
  try {
    const donos = new Map((await getDocs(collection(db, COL_USERNAMES))).docs.map(d => [d.id, d.data().uid]));
    const atuais = new Map([...perfis].filter(([, p]) => p.username).map(([uid, p]) => [p.username, uid]));
    const mudancas = [];
    for (const [nome, uid] of atuais) {
      if (!donos.has(nome)) mudancas.push(setDoc(doc(db, COL_USERNAMES, nome), { uid }));
    }
    for (const nome of donos.keys()) {
      if (!atuais.has(nome)) mudancas.push(deleteDoc(doc(db, COL_USERNAMES, nome)));
    }
    await Promise.allSettled(mudancas);
  } catch (e) {
    console.warn("Não deu para atualizar a lista de nomes:", e?.code || e);
  }
}

// Se o perfil foi apagado, o email continua com uma conta. Com a senha certa, o cadastro usa essa
// mesma conta; se ela ainda tem perfil, o email está mesmo em uso
async function criarOuReaproveitarConta(email, senha) {
  try {
    return await createUserWithEmailAndPassword(auth, email, senha);
  } catch (erro) {
    if (erro?.code !== "auth/email-already-in-use") throw erro;
    let cred;
    try {
      cred = await signInWithEmailAndPassword(auth, email, senha);
    } catch {
      throw erro;
    }
    if ((await getDoc(doc(db, COL_USUARIOS, cred.user.uid))).exists()) throw erro;
    return cred;
  }
}

async function entrarOuCadastrar(evento) {
  evento.preventDefault();
  const c = camposDoLogin();
  const botao = document.getElementById("btn-acao");
  mostrarErroLogin("");
  mostrarErroUsername("");
  if (botao.disabled) return; // já está enviando
  const falta = faltaNoLogin(c);
  if (falta) {
    mostrarErroLogin(falta[1]);
    document.getElementById(falta[0]).focus();
    return;
  }

  const textoDoBotao = botao.textContent;
  const carregando = (sim) => {
    botao.disabled = sim;
    botao.textContent = sim ? (modoAtual === "login" ? "Entrando…" : "Criando conta…") : textoDoBotao;
  };

  if (modoAtual === "login") {
    carregando(true);
    try {
      await signInWithEmailAndPassword(auth, c.email, c.senha);
    } catch (e) {
      mostrarErroLogin(mensagemDeErroAuth(e));
    } finally {
      carregando(false);
    }
    return;
  }

  if (!USERNAME_VALIDO.test(c.username)) {
    mostrarErroUsername("O nome de usuário pode ter até 30 caracteres: letras minúsculas, números, ponto e _.");
    return;
  }

  cadastroEmAndamento = true; // o app só abre no fim, depois de conferir o @
  carregando(true);
  let indisponivel = false;
  try {
    if (await nomeReservado(c.username)) {
      indisponivel = true;
      return; // o finally mostra o aviso
    }
    const cred = await criarOuReaproveitarConta(c.email, c.senha);
    // só dá para conferir o @ depois de logado (as regras exigem login para ler)
    if (await usernameEmUso(c.username, cred.user.uid)) {
      // desfaz a conta: a pessoa escolhe outro @ e tenta de novo
      await deleteUser(cred.user).catch(() => signOut(auth));
      indisponivel = true;
    } else {
      await setDoc(doc(db, COL_USUARIOS, cred.user.uid), {
        nome: c.nome,
        username: c.username,
        bio: "",
        seguindo: [],
        criadoEm: serverTimestamp()
      });
    }
  } catch (e) {
    console.error("Erro no cadastro:", e);
    mostrarErroLogin(mensagemDeErroAuth(e));
    if (auth.currentUser) await signOut(auth).catch(() => {}); // sem perfil não entra; dá para tentar de novo
  } finally {
    cadastroEmAndamento = false;
    carregando(false);
    if (indisponivel) mostrarErroUsername(textoIndisponivel(c.username));
    else if (auth.currentUser) abrirApp(auth.currentUser);
  }
}

async function sair() {
  try {
    await signOut(auth);
  } catch (e) {
    alert("Erro ao sair: " + e.message);
  }
}

document.getElementById("form-login").addEventListener("submit", entrarOuCadastrar);
document.getElementById("username").addEventListener("input", conferirUsernameDigitado);
document.getElementById("btn-trocar-modo").addEventListener("click", () => {
  if (document.getElementById("btn-acao").disabled) return; // enviando
  trocarModo(modoAtual === "login" ? "cadastro" : "login");
});

document.getElementById("btn-ver-senha").addEventListener("click", () => {
  const senha = document.getElementById("senha");
  const mostrar = senha.type === "password";
  senha.type = mostrar ? "text" : "password";
  const botao = document.getElementById("btn-ver-senha");
  botao.setAttribute("aria-label", mostrar ? "Ocultar senha" : "Mostrar senha");
  botao.firstElementChild.className = "fa-regular " + (mostrar ? "fa-eye-slash" : "fa-eye");
});

// ── Observa o estado de autenticação ──
function abrirApp(user) {
  if (meuUid === user.uid) return;
  meuUid = user.uid;
  document.body.classList.add("logado");
  iniciarDados();
  render();
}

onAuthStateChanged(auth, (user) => {
  const primeiraVez = document.body.classList.contains("iniciando");
  document.body.classList.remove("iniciando");
  if (user) {
    if (!cadastroEmAndamento) abrirApp(user);
  } else if (meuUid || primeiraVez) { // cadastro desfeito: não havia app aberto, o formulário fica como está
    pararDados();
    meuUid = null;
    semPerfil = false;
    document.body.classList.remove("logado", "sem-perfil");
    // a senha digitada não fica no formulário depois de sair
    document.getElementById("senha").value = "";
    definirModo(modoAoSair);
    modoAoSair = "login";
    history.replaceState(null, "", location.pathname + location.search);
    fecharTodosOsModais();
  }
});

// ══════════════════ DADOS EM TEMPO REAL ══════════════════
function iniciarDados() {
  if (cancelarListeners.length) return;

  cancelarListeners.push(onSnapshot(collection(db, COL_USUARIOS), (snap) => {
    perfis = new Map(snap.docs.map(d => [d.id, d.data({ serverTimestamps: "estimate" })]));
    // sem internet a lista pode vir vazia do aparelho: só o servidor diz que o perfil não existe
    const faltava = semPerfil;
    semPerfil = !perfis.has(meuUid) && !snap.metadata.fromCache;
    if (!carregou.perfis || (semPerfil && !faltava)) sincronizarNomes(); // solta o nome do perfil apagado
    carregou.perfis = true;
    if (semPerfil && !faltava) fecharTodosOsModais();
    atualizarMenu();
    render();
  }, erroDeLeitura));

  cancelarListeners.push(onSnapshot(query(collection(db, COL_POSTS), orderBy("data", "desc")), (snap) => {
    posts = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
    esquecerImagens();
    carregou.posts = true;
    render();
  }, erroDeLeitura));

  cancelarListeners.push(onSnapshot(query(collection(db, COL_COMENTARIOS), orderBy("data", "asc")), (snap) => {
    comentariosPorPost = new Map();
    for (const d of snap.docs) {
      const c = { id: d.id, ...d.data({ serverTimestamps: "estimate" }) };
      if (!comentariosPorPost.has(c.postId)) comentariosPorPost.set(c.postId, []);
      comentariosPorPost.get(c.postId).push(c);
    }
    carregou.comentarios = true;
    render();
  }, erroDeLeitura));

  // se os stories falharem (ex.: regras ainda não publicadas), o resto do app continua funcionando
  const ontem = new Date(Date.now() - DURACAO_STORY);
  cancelarListeners.push(onSnapshot(query(collection(db, COL_STORIES), where("data", ">", ontem), orderBy("data", "asc")), (snap) => {
    stories = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
    render();
  }, (erro) => console.error("Erro ao carregar os stories:", erro)));
  apagarMeusStoriesVencidos();

  cancelarListeners.push(onSnapshot(query(collection(db, COL_REELS), orderBy("data", "desc")), (snap) => {
    // a capa faz o papel da imagem, então curtidas, comentários e notificações servem para os dois
    reels = snap.docs.map(d => {
      const dados = d.data({ serverTimestamps: "estimate" });
      return { id: d.id, ...dados, imagem: dados.capa, reel: true };
    });
    carregouReels = true;
    esquecerImagens();
    render();
  }, (erro) => {
    console.error("Erro ao carregar os reels:", erro);
    carregouReels = true;
    render();
  }));
}

// esquece as imagens de publicações que não existem mais
function esquecerImagens() {
  const ids = new Set([...posts, ...reels].map(p => p.id));
  for (const chave of imagens.keys()) {
    if (!ids.has(chave.split(":")[1])) imagens.delete(chave);
  }
}

const acharPublicacao = (id) => posts.find(p => p.id === id) || reels.find(p => p.id === id);
const colecaoDe = (p) => (p.reel ? COL_REELS : COL_POSTS);
const linkDe = (p) => (p.reel ? "#/r/" : "#/p/") + encodeURIComponent(p.id);

function pararDados() {
  for (const cancelar of cancelarListeners) cancelar();
  cancelarListeners = [];
  perfis = new Map();
  posts = [];
  comentariosPorPost = new Map();
  stories = [];
  reels = [];
  carregouReels = false;
  esquecerVideos();
  esquecerSugestoes();
  carregou = { perfis: false, posts: false, comentarios: false };
  erroAoCarregar = false;
  rascunhos.clear();
  imagens.clear();
  animacoes.clear();
  document.getElementById("conteudo").replaceChildren();
  document.getElementById("conteudo").style.minHeight = "";
}

function erroDeLeitura(erro) {
  // Ex.: regras do Firestore negando acesso. No próximo login os listeners são criados de novo.
  console.error("Erro ao carregar os dados:", erro);
  pararDados();
  erroAoCarregar = true;
  render();
}

// ══════════════════ ROTAS ══════════════════
// #/ (feed), #/buscar, #/pessoas, #/reels, #/r/<id do reel>, #/p/<id do post>, #/u/<uid> (e /reels) e
// #/u/<uid>/seguidores (ou /seguindo)
function rotaAtual() {
  const [, tela, id, aba] = location.hash.split("/");
  if (tela === "u" && id && (aba === "seguidores" || aba === "seguindo")) {
    return { tela: "conexoes", id: decodeURIComponent(id), aba };
  }
  if (tela === "u" && id) return { tela: "perfil", id: decodeURIComponent(id), aba: aba === "reels" ? "reels" : "posts" };
  if (tela === "r" && id) return { tela: "reels", id: decodeURIComponent(id) };
  if (tela === "reels") return { tela: "reels" };
  if (tela === "p" && id) return { tela: "post", id: decodeURIComponent(id) };
  if (tela === "buscar") return { tela: "buscar" };
  if (tela === "pessoas") return { tela: "pessoas" };
  if (tela === "notificacoes") return { tela: "notificacoes" };
  return { tela: "feed" };
}

let rotaAnterior = rotaAtual();
let postVeioDaPesquisa = false; // decide quais posts (ou reels) aparecem em volta do que foi aberto
let postPosicionado = null; // post em que a tela já foi posicionada

// Publicações ↔ Reels do mesmo perfil: só o conteúdo de baixo muda. A página fica onde está,
// o cabeçalho é o mesmo e a linha desliza até a aba escolhida
function trocarAbaDoPerfil() {
  const conteudo = document.getElementById("conteudo");
  const rolagem = window.scrollY;
  const cabecalho = conteudo.querySelector(".perfil-cab");
  const antes = conteudo.querySelector(".perfil-aba.ativa")?.getBoundingClientRect();
  const comFoco = !!document.activeElement?.closest(".perfil-aba");
  // uma aba com pouca coisa encurtaria a página e puxaria a tela para cima
  conteudo.style.minHeight = rolagem ? rolagem + window.innerHeight + "px" : "";
  render();
  if (cabecalho) conteudo.querySelector(".perfil-cab")?.replaceWith(cabecalho);
  window.scrollTo(0, rolagem);

  const ativa = conteudo.querySelector(".perfil-aba.ativa");
  if (!ativa) return;
  if (comFoco) ativa.focus({ preventScroll: true });
  if (!antes || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const depois = ativa.getBoundingClientRect();
  ativa.animate([
    { transform: `translateX(${antes.left - depois.left}px) scaleX(${antes.width / depois.width})` },
    { transform: "none" }
  ], { duration: 220, easing: "ease-out", pseudoElement: "::after" });
}

window.addEventListener("hashchange", () => {
  const rota = rotaAtual();
  // o data-tela confirma que o perfil está mesmo na tela (sair da conta limpa a rota sem passar por aqui)
  if (rota.tela === "perfil" && rotaAnterior.tela === "perfil" && rota.id === rotaAnterior.id
      && document.getElementById("conteudo").dataset.tela === "perfil") {
    trocarAbaDoPerfil();
    rotaAnterior = rota;
    return;
  }
  document.getElementById("conteudo").style.minHeight = "";
  const abriuUm = rota.tela === "post" || (rota.tela === "reels" && rota.id);
  if (abriuUm && rotaAnterior.tela !== rota.tela) postVeioDaPesquisa = rotaAnterior.tela === "buscar";
  window.scrollTo(0, 0);
  postPosicionado = null; // a página do post rola sozinha até o post aberto
  esquecerSugestoes();
  render();
  animarTroca(rotaAnterior, rota);
  rotaAnterior = rota;
});

// Transição entre telas: abrir algo "mais fundo" entra pela direita, voltar entra pela esquerda
// e trocar entre as telas do menu sobe de leve. Só na navegação: o redesenho por dados novos não anima.
function profundidade(rota) {
  if (rota.tela === "conexoes") return 2;
  if (rota.tela === "post" || (rota.tela === "reels" && rota.id)) return 3;
  if (rota.tela === "notificacoes" || rota.tela === "pessoas" || (rota.tela === "perfil" && rota.id !== meuUid)) return 1;
  return 0;
}

let transicao = null;
function animarTroca(de, para) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const passo = Math.sign(profundidade(para) - profundidade(de));
  const inicio = passo ? `translateX(${passo * 36}px)` : "translateY(14px)";
  transicao?.cancel();
  transicao = document.getElementById("conteudo").animate(
    [{ opacity: 0, transform: inicio }, { opacity: 1, transform: "none" }],
    { duration: 280, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
  );
}

// O redesenho troca os elementos: guarda o campo em foco (e o cursor) para devolver depois
function guardarFoco() {
  const ativo = document.activeElement;
  if (!ativo?.dataset?.foco) return null;
  return { chave: ativo.dataset.foco, inicio: ativo.selectionStart, fim: ativo.selectionEnd };
}

function devolverFoco(foco) {
  if (!foco) return;
  const campo = document.querySelector(`[data-foco="${CSS.escape(foco.chave)}"]`);
  if (!campo) return;
  campo.focus({ preventScroll: true });
  try { campo.setSelectionRange(foco.inicio, foco.fim); } catch { /* campo sem seleção */ }
}

// Quem entrou mas não tem perfil vê só este convite, sem os menus
function criarConvite() {
  const caixa = el("section", "convite");
  const logo = el("img", "convite-logo");
  logo.src = "img/logo.png?v=20261223r";
  logo.alt = "Shaogallery";
  const botao = botaoTexto("Criar conta", "btn-azul convite-botao", () => {
    modoAoSair = "cadastro";
    sair();
  });
  caixa.append(logo, el("h2", null, "Toda galeria começa com a primeira foto"),
    el("p", null, "Crie sua conta, pendure a sua na parede e descubra o que seus amigos andam expondo."), botao);
  return caixa;
}

function render() {
  if (!meuUid) return;
  atualizarMenu();
  const conteudo = document.getElementById("conteudo");
  const rota = rotaAtual();
  conteudo.dataset.tela = rota.tela;
  document.body.classList.toggle("sem-perfil", semPerfil);
  document.body.classList.toggle("tela-reels", rota.tela === "reels" && !semPerfil);

  if (erroAoCarregar) {
    conteudo.replaceChildren(aviso("fa-solid fa-triangle-exclamation", "Não foi possível carregar",
      "Confira sua internet e as regras do Firestore, depois saia e entre de novo."));
    return;
  }
  if (semPerfil) {
    conteudo.dataset.tela = "convite";
    if (!conteudo.querySelector(".convite")) conteudo.replaceChildren(criarConvite());
    return;
  }
  if (!carregou.perfis || !carregou.posts || !carregou.comentarios) {
    const carregando = el("div", "carregando");
    carregando.append(icone("fa-solid fa-spinner fa-spin"));
    conteudo.replaceChildren(carregando);
    return;
  }

  const foco = guardarFoco();
  atualizarTopo(rota);
  if (comentariosAbertos) renderFolhaComentarios();
  if (rota.tela !== "notificacoes") novasDaVisita = null;
  atualizarAvisoNotificacoes();
  if (rota.tela === "perfil") renderPerfil(conteudo, rota.id, rota.aba);
  else if (rota.tela === "conexoes") renderConexoes(conteudo, rota.id, rota.aba);
  else if (rota.tela === "notificacoes") renderNotificacoes(conteudo);
  else if (rota.tela === "post") renderPaginaPost(conteudo, rota.id);
  else if (rota.tela === "buscar") renderBusca(conteudo);
  else if (rota.tela === "pessoas") renderPessoas(conteudo);
  else if (rota.tela === "reels") renderReels(conteudo, rota.id);
  else renderFeed(conteudo);
  devolverFoco(foco);
}

// Em qual ícone do menu a tela atual se encaixa. O perfil e os posts de outra pessoa, quando não
// vieram da Pesquisa, não são de nenhum
function itemDoMenu(rota) {
  if (rota.tela === "perfil" || rota.tela === "conexoes") return rota.id === meuUid ? "perfil" : "";
  if (rota.tela === "post") {
    if (postVeioDaPesquisa) return "buscar";
    return posts.find(p => p.id === rota.id)?.uid === meuUid ? "perfil" : "";
  }
  if (rota.tela === "pessoas") return "feed";
  return rota.tela;
}

function atualizarMenu() {
  if (!meuUid) return;
  const atual = itemDoMenu(rotaAtual());
  for (const item of document.querySelectorAll(".menu-item[data-rota], .topo-notif")) {
    const ativo = item.dataset.rota === atual;
    item.classList.toggle("ativo", ativo);
    if (ativo) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  // o ícone de Reels fica preenchido na própria tela; o do coração, em atualizarAvisoNotificacoes
  const reel = document.querySelector('.menu-item[data-rota="reels"] i');
  reel.classList.toggle("fa-solid", atual === "reels");
  reel.classList.toggle("fa-regular", atual !== "reels");
  document.getElementById("menu-perfil").href = "#/u/" + encodeURIComponent(meuUid);
  document.getElementById("menu-avatar").replaceChildren(criarAvatar({ ...meuPerfil(), uid: meuUid }, 26));
}

// ══════════════════ FEED ══════════════════
// Só quem eu sigo + os meus. Enquanto não há nada de quem sigo, "Encontrar pessoas" fica no topo
function renderFeed(conteudo) {
  const seguindo = new Set(meuPerfil()?.seguindo || []);
  const coluna = el("div", "coluna-feed");
  coluna.append(criarBarraPerfis(seguindo));

  const lista = posts.filter(p => p.uid === meuUid || seguindo.has(p.uid));
  const temSeguidos = lista.some(p => p.uid !== meuUid);
  // depois de tocar em Seguir, as sugestões não saem do lugar até trocar de tela
  if (!temSeguidos) sugestoesNoTopo = true;
  const sugestoes = criarSugestoes();

  if (sugestoesNoTopo) {
    if (!temSeguidos) {
      const algum = [...seguindo].some(uid => perfis.has(uid));
      coluna.append(aviso("fa-solid fa-user-group", algum ? "Nada novo por enquanto" : "Boas-vindas ao Shaogallery",
        algum ? "Quem você segue ainda não publicou fotos." : "Siga pessoas para ver as fotos e os stories delas aqui."));
    }
    if (sugestoes) coluna.append(sugestoes);
  }
  for (const p of lista) coluna.append(criarCardPost(p));
  if (temSeguidos) {
    coluna.append(aviso("fa-regular fa-circle-check", "Você já viu tudo",
      "Você já viu todas as publicações de quem você segue."));
    if (sugestoes && !sugestoesNoTopo) coluna.append(sugestoes);
  }
  conteudo.replaceChildren(coluna);
  const fileira = coluna.querySelector(".pessoas-fileira");
  if (fileira) fileira.scrollLeft = rolagemSugestoes;
}

// ══════════════════ ENCONTRAR PESSOAS ══════════════════
const LIMITE_SUGESTOES = 15;
let sugestoesNoTopo = false;
let sugeridos = [];        // ordem fixa durante a visita à tela: quem acabei de seguir continua ali, como "Seguindo"
let rolagemSugestoes = 0;

function esquecerSugestoes() {
  sugestoesNoTopo = false;
  sugeridos = [];
  rolagemSugestoes = 0;
}

// Quem foi fechado no X fica anotado só neste aparelho; continua aparecendo em "Ver tudo"
const chaveDispensados = () => "shaogallery_dispensados_" + meuUid;

function lerDispensados() {
  try {
    return new Set(JSON.parse(localStorage.getItem(chaveDispensados())) || []);
  } catch {
    return new Set();
  }
}

function dispensarSugestao(uid) {
  try {
    localStorage.setItem(chaveDispensados(), JSON.stringify([...lerDispensados().add(uid)]));
  } catch { /* sem localStorage: some só nesta visita */ }
  sugeridos = sugeridos.filter(s => s.uid !== uid);
  render();
}

// Primeiro quem tem mais gente em comum, depois quem me segue e quem tem mais seguidores
function atualizarSugeridos({ comDispensados = false } = {}) {
  const sigo = new Set(meuPerfil()?.seguindo || []);
  const dispensados = comDispensados ? new Set() : lerDispensados();
  const jaEstao = new Set(sugeridos.map(s => s.uid));
  const novos = [];
  for (const [uid, perfil] of perfis) {
    if (uid === meuUid || !perfil.username || sigo.has(uid) || jaEstao.has(uid) || dispensados.has(uid)) continue;
    const seguidores = seguidoresDe(uid);
    novos.push({
      uid,
      comum: seguidores.filter(x => sigo.has(x)).length,
      meSegue: (perfil.seguindo || []).includes(meuUid),
      seguidores: seguidores.length
    });
  }
  novos.sort((a, b) => b.comum - a.comum || b.meSegue - a.meSegue || b.seguidores - a.seguidores
    || perfis.get(a.uid).username.localeCompare(perfis.get(b.uid).username));
  sugeridos = [...sugeridos.filter(s => perfis.has(s.uid)), ...novos];
  return sugeridos;
}

function detalheSugestao(s) {
  if (s.comum) return numero(s.comum) + " em comum";
  if (s.meSegue) return "Segue você";
  return plural(s.seguidores, "seguidor", "seguidores");
}

function botaoSeguirSugestao(uid, classe) {
  const sigo = (meuPerfil()?.seguindo || []).includes(uid);
  const botao = botaoTexto(sigo ? "Seguindo" : "Seguir", (sigo ? "btn-cinza " : "btn-azul ") + classe, () => alternarSeguir(uid));
  botao.setAttribute("aria-label", (sigo ? "Deixar de seguir " : "Seguir ") + autorDe(uid).username);
  return botao;
}

function criarSugestoes() {
  const lista = atualizarSugeridos().slice(0, LIMITE_SUGESTOES);
  if (!lista.length) return null;
  const secao = el("section", "pessoas");
  secao.setAttribute("aria-label", "Encontrar pessoas");
  const cab = el("header", "pessoas-cab");
  const verTudo = el("a", "link-azul", "Ver tudo");
  verTudo.href = "#/pessoas";
  cab.append(el("h2", null, "Encontrar pessoas"), verTudo);

  const fileira = el("ul", "pessoas-fileira");
  for (const s of lista) {
    const autor = autorDe(s.uid);
    const cartao = el("li", "pessoa");
    const link = el("a", "pessoa-link");
    link.href = "#/u/" + encodeURIComponent(s.uid);
    link.append(criarAvatar(autor, 96), el("b", null, autor.nome || autor.username), el("span", null, detalheSugestao(s)));
    cartao.append(link, botaoSeguirSugestao(s.uid, "btn-largo"),
      botaoIcone("fa-solid fa-xmark", "Não sugerir " + autor.username, () => dispensarSugestao(s.uid), "btn-acao pessoa-fechar"));
    fileira.append(cartao);
  }
  fileira.addEventListener("scroll", () => { if (fileira.isConnected) rolagemSugestoes = fileira.scrollLeft; }, { passive: true });
  secao.append(cab, fileira);
  return secao;
}

function renderPessoas(conteudo) {
  const coluna = el("div", "coluna-conexoes");
  const cab = el("header", "conexoes-cab");
  cab.append(botaoIcone("fa-solid fa-arrow-left", "Voltar", voltarTela, "btn-acao"), el("h2", null, "Encontrar pessoas"));
  coluna.append(cab);
  const lista = atualizarSugeridos({ comDispensados: true });
  if (!lista.length) {
    coluna.append(aviso("fa-solid fa-user-group", "Ninguém novo por aqui", "Você já segue todo mundo. Quando alguém criar uma conta, aparece aqui."));
  } else {
    const ul = el("ul", "conexoes-lista");
    for (const s of lista) {
      const autor = autorDe(s.uid);
      const li = el("li", "conexao");
      const link = el("a", "conexao-pessoa");
      link.href = "#/u/" + encodeURIComponent(s.uid);
      const textos = el("span", "conexao-textos");
      textos.append(el("b", null, autor.username), el("span", null, [autor.nome, detalheSugestao(s)].filter(Boolean).join(" • ")));
      link.append(criarAvatar(autor, 54), textos);
      li.append(link, botaoSeguirSugestao(s.uid, "conexao-botao"));
      ul.append(li);
    }
    coluna.append(ul);
  }
  conteudo.replaceChildren(coluna);
}

// ══════════════════ STORIES NO TOPO ══════════════════
// Você e quem você segue. Quem tem story novo vem primeiro, com o anel colorido; sem story, abre o perfil
function criarBarraPerfis(seguindo) {
  const barra = el("section", "stories");
  barra.setAttribute("aria-label", "Perfis");

  // o seu: a foto abre o seu story (ou cria o primeiro) e o + sempre cria outro
  const criarStory = () => abrirNovaPublicacao("story");
  const tenho = storiesDe(meuUid).length > 0;
  const eu = el("div", "story");
  const meuAvatar = el("span", "story-foto story-eu" + classeAnel(meuUid));
  const abrirMeu = botaoTexto("", "story-abrir", tenho ? () => abrirStories([meuUid]) : criarStory);
  abrirMeu.setAttribute("aria-label", tenho ? "Ver seu story" : "Adicionar ao seu story");
  abrirMeu.append(criarAvatar({ ...meuPerfil(), uid: meuUid }, 80));
  meuAvatar.append(abrirMeu, botaoIcone("fa-solid fa-plus", "Adicionar ao seu story", criarStory, "story-mais"));
  eu.append(meuAvatar, el("span", "story-nome", "Seu story"));
  barra.append(eu);

  const uids = [...seguindo].filter(uid => perfis.has(uid));
  const ordem = (uid) => (!storiesDe(uid).length ? 2 : temStoryNovo(uid) ? 0 : 1);
  uids.sort((a, b) => ordem(a) - ordem(b));
  const comStory = uids.filter(uid => storiesDe(uid).length);
  for (const uid of uids) {
    const autor = autorDe(uid);
    const temStory = comStory.includes(uid);
    const item = el(temStory ? "button" : "a", "story");
    if (temStory) {
      item.type = "button";
      item.setAttribute("aria-label", "Ver story de " + autor.username);
      item.addEventListener("click", () => abrirStories(comStory, uid));
    } else {
      item.href = "#/u/" + encodeURIComponent(uid);
    }
    const foto = el("span", "story-foto" + classeAnel(uid));
    foto.append(criarAvatar(autor, 80));
    item.append(foto, el("span", "story-nome", autor.username));
    barra.append(item);
  }
  return barra;
}

// ══════════════════ STORIES ══════════════════
const TEMPO_POR_STORY = 5000; // ms de cada foto na tela
let visor = null; // enquanto aberto: { grupos: [{ uid, itens }], g, i, tempo, pronta, segurando }

const dataEmMs = (s) => (s.data?.toMillis ? s.data.toMillis() : Date.now());

function storiesDe(uid) {
  const limite = Date.now() - DURACAO_STORY;
  return stories.filter(s => s.uid === uid && dataEmMs(s) > limite);
}

// Quais stories já foram vistos fica anotado só neste aparelho (localStorage)
const chaveStoriesVistos = () => "shaogallery_stories_" + meuUid;

function lerStoriesVistos() {
  try {
    return new Set(JSON.parse(localStorage.getItem(chaveStoriesVistos())) || []);
  } catch {
    return new Set();
  }
}

function marcarStoryVisto(id) {
  const vistos = lerStoriesVistos().add(id);
  const ativos = new Set(stories.map(s => s.id)); // esquece os que já venceram
  try {
    localStorage.setItem(chaveStoriesVistos(), JSON.stringify([...vistos].filter(x => ativos.has(x))));
  } catch { /* sem espaço: só deixa de marcar como visto */ }
}

function temStoryNovo(uid) {
  const vistos = lerStoriesVistos();
  return storiesDe(uid).some(s => !vistos.has(s.id));
}

function classeAnel(uid) {
  if (!storiesDe(uid).length) return "";
  return temStoryNovo(uid) ? " story-anel" : " story-anel visto";
}

// O app só mostra as últimas 24 horas; os vencidos saem do banco quando o dono entra
async function apagarMeusStoriesVencidos() {
  try {
    const snap = await getDocs(query(collection(db, COL_STORIES), where("uid", "==", meuUid)));
    const limite = Date.now() - DURACAO_STORY;
    const vencidos = snap.docs.filter(d => dataEmMs(d.data({ serverTimestamps: "estimate" })) <= limite);
    await Promise.all(vencidos.map(d => deleteDoc(d.ref)));
  } catch (e) {
    console.error("Erro ao apagar stories vencidos:", e);
  }
}

// uids: a fila de pessoas; começa em "inicio" e segue para as próximas
function abrirStories(uids, inicio = uids[0]) {
  const grupos = uids.map(uid => ({ uid, itens: storiesDe(uid) })).filter(x => x.itens.length);
  const g = grupos.findIndex(x => x.uid === inicio);
  if (g < 0 || visor) return;
  visor = { grupos, g, i: 0, tempo: 0, pronta: false, segurando: false };
  visor.i = primeiroNaoVisto(grupos[g]);
  // entra no histórico para o "voltar" do celular fechar o story em vez de sair da tela
  history.pushState({ stories: true }, "", location.href);
  document.getElementById("visor").hidden = false;
  document.body.classList.add("modal-aberto");
  mostrarStory();
  document.getElementById("visor-fechar").focus({ preventScroll: true });
  andarStory.antes = performance.now();
  requestAnimationFrame(andarStory);
}

function primeiroNaoVisto(grupo) {
  const vistos = lerStoriesVistos();
  return Math.max(0, grupo.itens.findIndex(s => !vistos.has(s.id)));
}

// fecha pelo app: volta a entrada do histórico, e o popstate esconde a tela
function sairDosStories() {
  if (visor) history.back();
}

function fecharStories() {
  if (!visor) return;
  visor = null;
  document.getElementById("visor").hidden = true;
  document.getElementById("visor-foto").removeAttribute("src");
  if (!document.querySelector(".modal-overlay.aberto")) document.body.classList.remove("modal-aberto");
  render(); // atualiza os anéis
}

window.addEventListener("popstate", fecharStories);

function mostrarStory() {
  const grupo = visor.grupos[visor.g];
  const story = grupo.itens[visor.i];
  const autor = autorDe(grupo.uid);
  visor.tempo = 0;
  visor.pronta = false;

  const foto = document.getElementById("visor-foto");
  foto.src = story.imagem;
  foto.alt = "Story de " + autor.username;
  const pronta = () => { if (visor?.grupos[visor.g]?.itens[visor.i] === story) visor.pronta = true; };
  foto.decode().then(pronta, pronta); // o tempo só conta com a foto na tela

  const perfil = el("a", "visor-perfil");
  perfil.href = "#/u/" + encodeURIComponent(grupo.uid);
  perfil.append(criarAvatar(autor, 32), el("b", null, grupo.uid === meuUid ? "Seu story" : autor.username));
  perfil.addEventListener("click", (e) => {
    e.preventDefault();
    // troca a entrada do story no histórico pela do perfil
    if (location.hash === perfil.hash) sairDosStories();
    else location.replace(perfil.href);
  });
  document.getElementById("visor-quem").replaceChildren(perfil, criarTempo(story.data, "visor-tempo"));
  document.getElementById("visor-opcoes").hidden = grupo.uid !== meuUid;

  document.getElementById("visor-barras").replaceChildren(...grupo.itens.map((_, n) => {
    const barra = el("span", "visor-barra");
    const cheio = el("span");
    cheio.style.transform = `scaleX(${n < visor.i ? 1 : 0})`;
    barra.append(cheio);
    return barra;
  }));
  document.getElementById("visor-anterior").classList.toggle("sem-uso", visor.g === 0 && visor.i === 0);
  marcarStoryVisto(story.id);
}

function andarStory(agora) {
  if (!visor) return;
  const passou = Math.max(0, Math.min(agora - andarStory.antes, 100)); // aba escondida não conta
  andarStory.antes = agora;
  const parado = !visor.pronta || visor.segurando || document.querySelector(".modal-overlay.aberto");
  if (!parado) {
    visor.tempo += passou;
    const barra = document.getElementById("visor-barras").children[visor.i];
    barra.firstChild.style.transform = `scaleX(${Math.min(1, visor.tempo / TEMPO_POR_STORY)})`;
    if (visor.tempo >= TEMPO_POR_STORY && !proximoStory()) return;
  }
  requestAnimationFrame(andarStory);
}

// devolve false quando acabou a fila e os stories fecharam
function proximoStory() {
  if (visor.i < visor.grupos[visor.g].itens.length - 1) {
    visor.i++;
  } else if (visor.g < visor.grupos.length - 1) {
    visor.g++;
    visor.i = primeiroNaoVisto(visor.grupos[visor.g]);
  } else {
    sairDosStories();
    return false;
  }
  mostrarStory();
  return true;
}

function storyAnterior() {
  if (visor.i > 0) {
    visor.i--;
  } else if (visor.g > 0) {
    visor.g--;
    visor.i = visor.grupos[visor.g].itens.length - 1;
  }
  mostrarStory(); // no primeiro de todos, recomeça
}

function confirmarApagarStory() {
  const grupo = visor.grupos[visor.g];
  const story = grupo.itens[visor.i];
  abrirOpcoes({
    titulo: "Apagar story?",
    itens: [{
      rotulo: "Apagar", perigo: true, acao: async () => {
        try {
          await deleteDoc(doc(db, COL_STORIES, story.id));
        } catch (e) {
          console.error("Erro ao apagar o story:", e);
          mostrarToast("Não foi possível apagar o story.");
          return;
        }
        mostrarToast("Story apagado");
        if (!visor) return;
        grupo.itens = grupo.itens.filter(s => s !== story);
        if (!grupo.itens.length) {
          sairDosStories();
        } else {
          visor.i = Math.min(visor.i, grupo.itens.length - 1);
          mostrarStory();
        }
      }
    }]
  });
}

(function prepararVisor() {
  document.getElementById("visor-fechar").addEventListener("click", sairDosStories);
  document.getElementById("visor-opcoes").addEventListener("click", confirmarApagarStory);
  document.getElementById("visor-anterior").addEventListener("click", storyAnterior);
  document.getElementById("visor-proximo").addEventListener("click", proximoStory);
  document.addEventListener("keydown", (e) => {
    if (!visor || document.querySelector(".modal-overlay.aberto")) return;
    if (e.key === "ArrowRight") proximoStory();
    else if (e.key === "ArrowLeft") storyAnterior();
  });

  // toque: lado esquerdo volta, o resto avança; segurar pausa; arrastar para baixo fecha
  const quadro = document.getElementById("visor-quadro");
  const toque = document.getElementById("visor-toque");
  let inicio = null;
  const soltar = () => {
    inicio = null;
    quadro.classList.remove("segurando");
    if (visor) visor.segurando = false;
  };
  toque.addEventListener("pointerdown", (e) => {
    if (!visor || e.button !== 0) return;
    inicio = { x: e.clientX, y: e.clientY, quando: performance.now() };
    visor.segurando = true;
    quadro.classList.add("segurando");
    toque.setPointerCapture(e.pointerId);
  });
  toque.addEventListener("pointerup", (e) => {
    if (!inicio) return;
    const { x, y, quando } = inicio;
    soltar();
    if (!visor) return;
    if (e.clientY - y > 80) { sairDosStories(); return; }
    if (performance.now() - quando > 300 || Math.hypot(e.clientX - x, e.clientY - y) > 20) return;
    const area = toque.getBoundingClientRect();
    if (e.clientX - area.left < area.width / 3) storyAnterior();
    else proximoStory();
  });
  toque.addEventListener("pointercancel", soltar);
  toque.addEventListener("contextmenu", (e) => e.preventDefault());
})();

// ══════════════════ UM POST ══════════════════
function imagemDoPost(p, onde) {
  const chave = `${onde}:${p.id}`;
  let img = imagens.get(chave);
  if (!img) {
    img = el("img");
    img.src = p.imagem;
    img.alt = `${p.reel ? "Vídeo" : "Foto"} de ${autorDe(p.uid).username}` + (p.legenda ? ": " + p.legenda.slice(0, 100) : "");
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;
    imagens.set(chave, img);
  }
  return img;
}

function criarCardPost(p, { pagina = false } = {}) {
  const autor = autorDe(p.uid);
  const card = el("article", "post-card" + (pagina ? " pagina" : ""));
  card.dataset.post = p.id;

  // ── cabeçalho: foto, @, tempo e "..." ──
  const cab = el("header", "post-cab");
  cab.append(
    linkPerfil(p.uid, criarAvatar(autor, 32), "post-avatar"),
    linkPerfil(p.uid, autor.username, "post-autor")
  );
  if (!pagina) cab.append(el("span", "post-ponto", "•"), criarTempo(p.data));
  cab.append(botaoIcone("fa-solid fa-ellipsis", "Mais opções", () => abrirOpcoesPost(p), "btn-acao post-mais"));

  // ── foto: toque duplo curte ──
  const foto = el("div", "post-foto");
  const imagem = imagemDoPost(p, "feed");
  imagem.style.aspectRatio = `auto ${1 / proporcaoDoPost(p)}`; // guarda o lugar da foto antes de carregar
  foto.append(imagem);
  const pop = el("div", "coracao-pop");
  pop.append(icone("fa-solid fa-heart"));
  aplicarAnimacao(pop, "pop:" + p.id, 800, "animar");
  foto.append(pop);
  foto.addEventListener("dblclick", () => curtirComDuploToque(p));

  // ── ações, curtidas, legenda e comentários ──
  const lado = el("div", "post-lado");
  const curtidas = p.curtidoPor || [];
  const curti = curtidas.includes(meuUid);
  const comentarios = comentariosPorPost.get(p.id) || [];

  const acoes = el("div", "post-acoes");
  const btnCurtir = botaoIcone(curti ? "fa-solid fa-heart" : "fa-regular fa-heart", curti ? "Descurtir" : "Curtir",
    () => alternarCurtida(p), "btn-acao btn-curtir" + (curti ? " ativo" : ""));
  btnCurtir.setAttribute("aria-pressed", String(curti));
  aplicarAnimacao(btnCurtir, "curtir:" + p.id, 450, "pulo");
  const btnComentar = botaoIcone("fa-regular fa-comment", "Comentar", () => {
    if (pagina) card.querySelector(".form-comentario input")?.focus();
    else abrirComentarios(p.id);
  });
  const btnLink = botaoIcone("fa-regular fa-paper-plane", "Copiar link", () => copiarLink(p));
  acoes.append(btnCurtir, btnComentar, btnLink);

  lado.append(acoes);
  if (curtidas.length) lado.append(el("p", "post-curtidas", plural(curtidas.length, "curtida", "curtidas")));

  if (pagina) {
    // na página do post, a legenda vira o primeiro "comentário" e todos aparecem
    const lista = el("ul", "comentarios");
    if (p.legenda) lista.append(criarComentario({ uid: p.uid, texto: p.legenda, data: p.data }, p, { legenda: true }));
    for (const c of comentarios) lista.append(criarComentario(c, p));
    if (!p.legenda && comentarios.length === 0) {
      lista.append(el("li", "comentarios-vazio", "Ainda não há comentários. Comece a conversa."));
    }
    lado.append(lista, criarTempo(p.data, "tempo post-data"));
  } else {
    if (p.legenda) lado.append(criarLegenda(p, autor));
    if (comentarios.length > 2) {
      const verTodos = botaoTexto(`Ver todos os ${numero(comentarios.length)} comentários`, "post-ver-comentarios",
        () => abrirComentarios(p.id));
      lado.append(verTodos);
    }
    for (const c of comentarios.slice(-2)) {
      const linha = el("p", "post-comentario");
      linha.append(linkPerfil(c.uid, autorDe(c.uid).username, "nome-forte"), " ", c.texto);
      lado.append(linha);
    }
  }

  lado.append(criarFormComentario(p));

  if (pagina) {
    // no computador, o cabeçalho fica ao lado da foto (como no Instagram)
    card.append(foto, cab, lado);
  } else {
    card.append(cab, foto, lado);
  }
  return card;
}

// Legenda longa: mostra o começo e o botão "mais"
function criarLegenda(p, autor) {
  const legenda = el("p", "post-legenda");
  const chave = "legenda-aberta:" + p.id;
  const longa = p.legenda.length > 125 || p.legenda.split("\n").length > 2;
  const aberta = rascunhos.get(chave) === "1";
  legenda.append(linkPerfil(p.uid, autor.username, "nome-forte"), " ");
  if (longa && !aberta) {
    legenda.append(p.legenda.split("\n").slice(0, 2).join("\n").slice(0, 125).trimEnd() + "… ");
    legenda.append(botaoTexto("mais", "btn-mais", () => {
      rascunhos.set(chave, "1");
      render();
    }));
  } else {
    legenda.append(p.legenda);
  }
  return legenda;
}

function criarComentario(c, post, { legenda = false } = {}) {
  const autor = autorDe(c.uid);
  const li = el("li", "comentario" + (legenda ? " comentario-legenda" : ""));
  const texto = el("div", "comentario-texto");
  const linha = el("p");
  linha.append(linkPerfil(c.uid, autor.username, "nome-forte"), " ", c.texto);
  const rodape = el("p", "comentario-rodape");
  rodape.append(criarTempo(c.data));
  texto.append(linha, rodape);
  li.append(linkPerfil(c.uid, criarAvatar(autor, 32), "comentario-avatar"), texto);

  // quem comentou e o dono do post podem apagar o comentário
  if (!legenda && (c.uid === meuUid || post.uid === meuUid)) {
    li.append(botaoIcone("fa-regular fa-trash-can", "Apagar comentário", () => confirmarApagarComentario(c), "btn-acao comentario-apagar"));
  }
  return li;
}

function criarFormComentario(p) {
  const chave = "comentario:" + p.id;
  const form = el("form", "form-comentario");
  const input = el("input");
  input.type = "text";
  input.placeholder = "Adicione um comentário...";
  input.maxLength = LIMITE_COMENTARIO;
  input.autocomplete = "off";
  input.dataset.foco = chave;
  input.value = rascunhos.get(chave) || "";
  input.setAttribute("aria-label", "Adicione um comentário");
  const enviar = el("button", null, "Publicar");
  enviar.type = "submit";
  enviar.disabled = !input.value.trim();
  input.addEventListener("input", () => {
    rascunhos.set(chave, input.value);
    enviar.disabled = !input.value.trim();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    comentar(p, input);
  });
  form.append(input, enviar);
  return form;
}

// ══════════════════ ABA DE COMENTÁRIOS ══════════════════
// Sobe de baixo no celular (no computador fica no meio), com a legenda no topo,
// "Responder", atalhos de emoji e o campo fixo embaixo, como no Instagram
let comentariosAbertos = null; // id do post
let rolarComentariosAteOFim = false;
const EMOJIS_RAPIDOS = ["❤️", "🙌", "🔥", "👏", "😢", "😍", "😮", "😂"];

function abrirComentarios(postId) {
  comentariosAbertos = postId;
  const p = acharPublicacao(postId);
  const input = document.getElementById("input-folha-comentario");
  input.value = rascunhos.get("comentario:" + postId) || "";
  input.placeholder = "Adicione um comentário para " + autorDe(p?.uid).username + "...";
  document.getElementById("btn-folha-publicar").disabled = !input.value.trim();
  document.getElementById("folha-avatar").replaceChildren(criarAvatar({ ...meuPerfil(), uid: meuUid }, 36));
  renderFolhaComentarios();
  mostrarModal(document.getElementById("modal-comentarios"));
  document.getElementById("lista-comentarios").scrollTop = 0;
}

function fecharComentarios() {
  if (!comentariosAbertos) return;
  comentariosAbertos = null;
  esconderModal(document.getElementById("modal-comentarios"));
}

function renderFolhaComentarios() {
  const p = acharPublicacao(comentariosAbertos);
  if (!p) { // o post foi apagado com a aba aberta
    fecharComentarios();
    return;
  }
  const lista = document.getElementById("lista-comentarios");
  const rolagem = lista.scrollTop;
  const itens = [];
  if (p.legenda) itens.push(criarComentarioFolha({ uid: p.uid, texto: p.legenda, data: p.data }, p, true));
  const comentarios = comentariosPorPost.get(p.id) || [];
  for (const c of comentarios) itens.push(criarComentarioFolha(c, p, false));
  if (!comentarios.length) {
    const vazio = el("li", "folha-vazio");
    vazio.append(el("b", null, "Ainda não há comentários"), el("span", null, "Inicie a conversa."));
    itens.push(vazio);
  }
  lista.replaceChildren(...itens);
  if (rolarComentariosAteOFim) {
    lista.scrollTop = lista.scrollHeight;
    rolarComentariosAteOFim = false;
  } else {
    lista.scrollTop = rolagem;
  }
}

function criarComentarioFolha(c, post, legenda) {
  const autor = autorDe(c.uid);
  const li = el("li", "coment" + (legenda ? " coment-legenda" : ""));
  li.append(linkPerfil(c.uid, criarAvatar(autor, 36), "coment-avatar"));

  const corpo = el("div", "coment-corpo");
  const topo = el("p", "coment-topo");
  topo.append(linkPerfil(c.uid, autor.username, "coment-nome"), " ", criarTempo(c.data, "tempo coment-tempo"));
  const texto = el("p", "coment-texto", c.texto);
  corpo.append(topo, texto);

  if (!legenda) {
    const acoes = el("div", "coment-acoes");
    acoes.append(botaoTexto("Responder", "coment-acao", () => responderComentario(autor.username)));
    // quem comentou e o dono do post podem apagar
    if (c.uid === meuUid || post.uid === meuUid) {
      acoes.append(botaoTexto("Apagar", "coment-acao", () => confirmarApagarComentario(c)));
    }
    corpo.append(acoes);
  }
  li.append(corpo);
  return li;
}

function responderComentario(username) {
  const input = document.getElementById("input-folha-comentario");
  const mencao = "@" + username + " ";
  if (!input.value.startsWith(mencao)) input.value = mencao + input.value.replace(/^@\S+\s/, "");
  input.dispatchEvent(new Event("input"));
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

(function prepararFolhaComentarios() {
  const input = document.getElementById("input-folha-comentario");
  const publicar = document.getElementById("btn-folha-publicar");
  input.addEventListener("input", () => {
    if (comentariosAbertos) rascunhos.set("comentario:" + comentariosAbertos, input.value);
    publicar.disabled = !input.value.trim();
  });
  document.getElementById("form-folha-comentario").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = acharPublicacao(comentariosAbertos);
    if (!p || !input.value.trim()) return;
    rolarComentariosAteOFim = true;
    comentar(p, input);
    publicar.disabled = true;
  });
  const emojis = document.getElementById("emojis-comentario");
  for (const emoji of EMOJIS_RAPIDOS) {
    const b = botaoTexto(emoji, "folha-emoji", () => {
      // coloca o emoji onde está o cursor
      const inicio = input.selectionStart ?? input.value.length;
      const fim = input.selectionEnd ?? input.value.length;
      input.value = (input.value.slice(0, inicio) + emoji + input.value.slice(fim)).slice(0, LIMITE_COMENTARIO);
      input.dispatchEvent(new Event("input"));
      input.focus();
      const pos = Math.min(inicio + emoji.length, input.value.length);
      input.setSelectionRange(pos, pos);
    });
    b.setAttribute("aria-label", "Inserir " + emoji);
    emojis.append(b);
  }
  document.getElementById("btn-fechar-comentarios").addEventListener("click", fecharComentarios);
})();

// ══════════════════ PÁGINA DE UM POST ══════════════════
function renderPaginaPost(conteudo, id) {
  const p = posts.find(x => x.id === id);
  if (!p) {
    conteudo.replaceChildren(criarBarraVoltar("Publicação"), aviso("fa-regular fa-face-frown", "Esta publicação não está disponível",
      "O link pode estar quebrado ou a publicação foi apagada."));
    return;
  }
  // no redesenho (curtida, comentário ou post novo), o post que está na tela não sai do lugar.
  // Mede antes de montar a página nova, que reaproveita as fotos desta
  const ancora = postPosicionado === id
    ? [...conteudo.querySelectorAll(".post-card")].find(c => c.getBoundingClientRect().bottom > 100)
    : null;
  const antes = ancora?.getBoundingClientRect().top;

  // o post abre no lugar dele na lista, como no app do Instagram: os mais novos em cima e os
  // mais antigos embaixo. Vindo da Pesquisa, os do Explorar; senão, os da mesma pessoa
  const lista = postVeioDaPesquisa ? posts : posts.filter(x => x.uid === p.uid);
  const posicao = lista.indexOf(p);
  const coluna = el("div", "coluna-post");
  if (posicao > 0) coluna.append(criarSequencia(lista.slice(0, posicao), "Publicações mais novas"));
  const daqui = el("div", "post-daqui");
  daqui.append(criarCardPost(p, { pagina: true }));
  if (posicao < lista.length - 1) daqui.append(criarSequencia(lista.slice(posicao + 1), "Publicações mais antigas"));
  coluna.append(daqui);
  const barra = postVeioDaPesquisa
    ? criarBarraVoltar("Explorar")
    : criarBarraVoltar("Publicações", autorDe(p.uid).username);
  conteudo.replaceChildren(barra, coluna);
  if (postPosicionado !== id) {
    postPosicionado = id;
    if (posicao > 0) daqui.scrollIntoView({ block: "start" });
  } else if (ancora) {
    const card = conteudo.querySelector(`.post-card[data-post="${CSS.escape(ancora.dataset.post)}"]`);
    if (card) window.scrollBy(0, card.getBoundingClientRect().top - antes);
  }
}

function criarSequencia(lista, rotulo) {
  const sequencia = el("section", "post-sequencia");
  sequencia.setAttribute("aria-label", rotulo);
  for (const p of lista) sequencia.append(criarCardPost(p));
  return sequencia;
}

function voltarTela() {
  if (history.length > 1) history.back();
  else location.hash = "#/";
}

function criarBarraVoltar(titulo, acima) {
  const barra = el("div", "barra-voltar");
  barra.append(botaoIcone("fa-solid fa-chevron-left", "Voltar", voltarTela, "btn-acao"));
  const h2 = el("h2");
  if (acima) h2.append(el("span", "barra-acima", acima));
  h2.append(titulo);
  barra.append(h2);
  return barra;
}

// ══════════════════ MOSAICO (pesquisa e perfil) ══════════════════
// Colunas com cada foto na proporção original, como no VSCO
const telaLarga = matchMedia("(min-width: 768px)");
telaLarga.addEventListener("change", () => render());

const proporcoes = new Map(); // id do post → altura ÷ largura
// Lê o tamanho no cabeçalho do JPEG: assim o lugar da foto já fica reservado antes de ela carregar
function proporcaoDoPost(p) {
  if (proporcoes.has(p.id)) return proporcoes.get(p.id);
  let proporcao = 1;
  try {
    const base64 = p.imagem.slice(p.imagem.indexOf(",") + 1);
    const bytes = atob(base64.slice(0, 64000 - (64000 % 4)));
    let i = 2;
    while (i < bytes.length - 9) {
      const marca = bytes.charCodeAt(i + 1);
      const par = (n) => bytes.charCodeAt(i + n) * 256 + bytes.charCodeAt(i + n + 1);
      if (marca >= 0xc0 && marca <= 0xc3) {
        proporcao = par(5) / par(7) || 1;
        break;
      }
      i += 2 + par(2);
    }
  } catch { /* cabeçalho estranho: fica quadrada */ }
  proporcoes.set(p.id, proporcao);
  return proporcao;
}

function criarMosaico(lista) {
  const mosaico = el("div", "mosaico");
  const colunas = Array.from({ length: telaLarga.matches ? 3 : 2 }, () => ({ caixa: el("div", "mosaico-coluna"), altura: 0 }));
  for (const p of lista) {
    // cada foto vai para a coluna mais curta, então as mais novas ficam em cima
    const menor = colunas.reduce((a, b) => (b.altura < a.altura - 0.01 ? b : a));
    const proporcao = proporcaoDoPost(p);
    menor.caixa.append(criarItemMosaico(p, proporcao));
    menor.altura += proporcao + 0.03;
  }
  mosaico.append(...colunas.map(c => c.caixa));
  return mosaico;
}

function criarItemMosaico(p, proporcao) {
  const foto = el("a", "mosaico-foto");
  foto.href = linkDe(p);
  foto.setAttribute("aria-label", `${p.reel ? "Reel" : "Publicação"} de ${autorDe(p.uid).username}`);
  foto.style.aspectRatio = String(1 / proporcao);
  foto.append(imagemDoPost(p, "mosaico"));
  if (p.reel) {
    const marca = el("span", "mosaico-video"); // mostra que é vídeo
    marca.append(icone("fa-solid fa-play"));
    foto.append(marca);
  }
  return foto;
}

// ══════════════════ PESQUISA ══════════════════
function renderBusca(conteudo) {
  const termo = rascunhos.get("busca") || "";
  const coluna = el("div", "coluna-busca");

  const caixa = el("div", "busca-caixa");
  caixa.append(icone("fa-solid fa-magnifying-glass"));
  const input = el("input");
  input.type = "search";
  input.placeholder = "Pesquisar";
  input.value = termo;
  input.dataset.foco = "busca";
  input.autocomplete = "off";
  input.setAttribute("aria-label", "Pesquisar perfis");
  input.addEventListener("input", () => {
    rascunhos.set("busca", input.value);
    render();
  });
  caixa.append(input);
  if (termo) {
    caixa.append(botaoIcone("fa-solid fa-circle-xmark", "Limpar pesquisa", () => {
      rascunhos.set("busca", "");
      render();
      document.querySelector('[data-foco="busca"]')?.focus();
    }, "btn-acao busca-limpar"));
  }
  coluna.append(caixa);

  const t = normalizar(termo.trim().replace(/^@/, ""));
  if (t) {
    const achados = [...perfis.entries()]
      .filter(([, perfil]) => normalizar(perfil.username).includes(t) || normalizar(perfil.nome).includes(t))
      // quem começa com o termo aparece primeiro
      .sort(([, a], [, b]) => Number(!normalizar(a.username).startsWith(t)) - Number(!normalizar(b.username).startsWith(t))
        || a.username.localeCompare(b.username))
      .slice(0, 50);
    if (achados.length === 0) {
      coluna.append(el("p", "busca-nada", "Nenhum resultado encontrado."));
    } else {
      const lista = el("ul", "lista-perfis");
      for (const [uid] of achados) lista.append(criarLinhaPerfil(uid));
      coluna.append(lista);
    }
  } else {
    coluna.append(el("h2", "titulo-secao", "Explorar"));
    const tudo = [...posts, ...reels].sort((a, b) => dataEmMs(b) - dataEmMs(a)); // fotos e vídeos juntos
    coluna.append(tudo.length ? criarMosaico(tudo) : el("p", "busca-nada", "Nenhuma publicação ainda."));
  }
  conteudo.replaceChildren(coluna);
}

function criarLinhaPerfil(uid) {
  const autor = autorDe(uid);
  const perfil = perfis.get(uid);
  const li = el("li");
  const link = el("a", "linha-perfil");
  link.href = "#/u/" + encodeURIComponent(uid);
  const textos = el("span", "linha-perfil-textos");
  textos.append(el("b", null, autor.username));
  const seguidores = contarSeguidores(uid);
  const detalhe = [perfil.nome, plural(seguidores, "seguidor", "seguidores")].filter(Boolean).join(" • ");
  textos.append(el("span", null, uid === meuUid ? "Você" : detalhe));
  link.append(criarAvatar(autor, 44), textos);
  li.append(link);
  return li;
}

function contarSeguidores(uid) {
  let total = 0;
  for (const outro of perfis.values()) {
    if ((outro.seguindo || []).includes(uid)) total++;
  }
  return total;
}

// ══════════════════ PERFIL ══════════════════
// topo do celular: no perfil mostra o @ e, no seu, o menu ☰ (com Sair)
function atualizarTopo(rota) {
  const perfil = rota.tela === "perfil" ? perfis.get(rota.id) : null;
  const titulo = document.getElementById("topo-titulo");
  titulo.textContent = perfil?.username || "";
  titulo.hidden = !perfil;
  document.querySelector(".topo-logo").hidden = !!perfil;
  document.getElementById("topo-menu").hidden = !perfil || rota.id !== meuUid;
  // o meu perfil é uma aba do menu, então só o das outras pessoas tem a setinha
  const deOutro = !!perfil && rota.id !== meuUid;
  document.getElementById("topo-voltar").hidden = !deOutro;
  document.getElementById("topo-criar").hidden = deOutro; // a setinha fica no lugar do +
  document.querySelector(".topo").classList.toggle("com-voltar", deOutro);
}

document.getElementById("topo-voltar").addEventListener("click", voltarTela);

document.getElementById("topo-menu").addEventListener("click", () => {
  abrirOpcoes({
    itens: [
      { rotulo: "Editar perfil", acao: () => abrirEditarPerfil() },
      { rotulo: "Compartilhar perfil", acao: () => compartilharPerfil(meuUid) },
      { rotulo: "Sair", perigo: true, acao: sair }
    ]
  });
});

// no celular abre o menu de compartilhar do aparelho; no computador copia o link
async function compartilharPerfil(uid) {
  const perfil = perfis.get(uid);
  const url = location.origin + location.pathname + "#/u/" + encodeURIComponent(uid);
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({ title: "@" + (perfil?.username || "") + " no Shaogallery", url });
      return;
    } catch (e) {
      if (e?.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    mostrarToast("Link do perfil copiado");
  } catch {
    prompt("Copie o link:", url);
  }
}

function renderPerfil(conteudo, uid, abaAtual) {
  const perfil = perfis.get(uid);
  if (!perfil) {
    conteudo.replaceChildren(criarBarraVoltar("Perfil"), aviso("fa-regular fa-face-frown", "Esta página não está disponível",
      "O link pode estar quebrado ou o perfil foi removido."));
    return;
  }
  const eu = uid === meuUid;
  const doPerfil = posts.filter(p => p.uid === uid);
  const reelsDoPerfil = reels.filter(p => p.uid === uid);
  const seguindo = (perfil.seguindo || []).filter(x => perfis.has(x)).length;

  const coluna = el("div", "coluna-perfil");
  const cab = el("header", "perfil-cab");

  const avatar = el("div", "perfil-avatar");
  if (storiesDe(uid).length) {
    const abrir = botaoTexto("", "perfil-story" + classeAnel(uid), () => abrirStories([uid]));
    abrir.setAttribute("aria-label", "Ver story de " + perfil.username);
    abrir.append(criarAvatar({ ...perfil, uid }, 150));
    avatar.append(abrir);
  } else {
    avatar.append(criarAvatar({ ...perfil, uid }, 150));
  }

  const nomeLinha = el("div", "perfil-linha-nome");
  nomeLinha.append(el("h2", "perfil-username", perfil.username));
  // no celular, o nome aparece ao lado da foto (o @ já está no topo)
  const nomeCurto = el("p", "perfil-nome-curto", perfil.nome || perfil.username);

  const botoes = el("div", "perfil-botoes");
  if (eu) {
    botoes.append(botaoTexto("Editar perfil", "btn-cinza", () => abrirEditarPerfil()));
    botoes.append(botaoTexto("Compartilhar perfil", "btn-cinza", () => compartilharPerfil(uid)));
  } else {
    const sigo = (meuPerfil()?.seguindo || []).includes(uid);
    const seguir = botaoTexto(sigo ? "Seguindo" : "Seguir", sigo ? "btn-cinza" : "btn-azul", () => alternarSeguir(uid));
    seguir.setAttribute("aria-pressed", String(sigo));
    if (sigo) seguir.append(" ", icone("fa-solid fa-chevron-down"));
    botoes.append(seguir, botaoTexto("Compartilhar perfil", "btn-cinza", () => compartilharPerfil(uid)));
  }

  const numeros = el("ul", "perfil-numeros");
  for (const [n, um, varios, aba] of [
    [doPerfil.length + reelsDoPerfil.length, "post", "posts"],
    [contarSeguidores(uid), "seguidor", "seguidores", "seguidores"],
    [seguindo, "seguindo", "seguindo", "seguindo"]
  ]) {
    const li = el("li");
    // seguidores e seguindo abrem a lista de pessoas
    const alvo = aba ? el("a", "perfil-numero-link") : li;
    if (aba) {
      alvo.href = "#/u/" + encodeURIComponent(uid) + "/" + aba;
      li.append(alvo);
    }
    alvo.append(el("b", null, numero(n)), el("span", null, " " + (n === 1 ? um : varios)));
    numeros.append(li);
  }

  const bio = el("div", "perfil-bio");
  if (perfil.nome) bio.append(el("p", "perfil-nome", perfil.nome));
  if (perfil.bio) bio.append(el("p", "perfil-texto", perfil.bio));

  cab.append(avatar, nomeLinha, nomeCurto, numeros, bio, botoes);

  const abas = el("div", "perfil-abas");
  for (const [chave, rotulo, classe] of [
    ["posts", "Publicações", "fa-solid fa-table-cells"],
    ["reels", "Reels", "fa-regular fa-circle-play"]
  ]) {
    const aba = el("a", "perfil-aba" + (abaAtual === chave ? " ativa" : ""));
    aba.href = "#/u/" + encodeURIComponent(uid) + (chave === "reels" ? "/reels" : "");
    aba.setAttribute("aria-label", rotulo);
    if (abaAtual === chave) aba.setAttribute("aria-current", "page");
    aba.append(icone(classe), el("span", "perfil-aba-texto", " " + rotulo));
    // trocar de aba não empilha no histórico, assim "voltar" sai do perfil
    aba.addEventListener("click", (e) => {
      e.preventDefault();
      location.replace(aba.href);
    });
    abas.append(aba);
  }

  coluna.append(cab, abas);
  if (abaAtual === "reels") {
    coluna.append(reelsDoPerfil.length ? criarGradeReels(reelsDoPerfil)
      : aviso("fa-regular fa-circle-play", eu ? "Compartilhe vídeos" : "Ainda não há reels",
        eu ? "Os vídeos que você postar aparecem aqui e na aba Reels." : undefined));
  } else if (doPerfil.length) {
    coluna.append(criarGradePosts(doPerfil));
  } else if (eu) {
    coluna.append(aviso("fa-solid fa-camera", "Compartilhe fotos", "Quando você compartilhar fotos, elas aparecerão no seu perfil."));
    const btn = botaoTexto("Compartilhar sua primeira foto", "link-azul vazio-botao", abrirNovaPublicacao);
    coluna.append(btn);
  } else {
    coluna.append(aviso("fa-solid fa-camera", "Ainda não há publicações"));
  }
  conteudo.replaceChildren(coluna);
}

// ══════════════════ SEGUIDORES E SEGUINDO ══════════════════
function seguidoresDe(uid) {
  return [...perfis.entries()].filter(([, p]) => (p.seguindo || []).includes(uid)).map(([id]) => id);
}

function renderConexoes(conteudo, uid, aba) {
  const perfil = perfis.get(uid);
  if (!perfil) {
    conteudo.replaceChildren(criarBarraVoltar("Perfil"), aviso("fa-regular fa-face-frown", "Esta página não está disponível",
      "O link pode estar quebrado ou o perfil foi removido."));
    return;
  }
  const eu = uid === meuUid;
  const seguidores = seguidoresDe(uid);
  const seguindo = (perfil.seguindo || []).filter(x => perfis.has(x));
  const base = "#/u/" + encodeURIComponent(uid);

  const coluna = el("div", "coluna-conexoes");

  const cab = el("header", "conexoes-cab");
  cab.append(botaoIcone("fa-solid fa-arrow-left", "Voltar ao perfil", () => {
    location.hash = base;
  }, "btn-acao"), el("h2", null, perfil.username));

  // abas: trocar de aba não empilha no histórico, assim "voltar" sai da lista
  const abas = el("nav", "conexoes-abas");
  abas.setAttribute("aria-label", "Seguidores e seguindo");
  for (const [chave, n, um, varios] of [
    ["seguidores", seguidores.length, "seguidor", "seguidores"],
    ["seguindo", seguindo.length, "seguindo", "seguindo"]
  ]) {
    const link = el("a", "conexoes-aba" + (aba === chave ? " ativa" : ""), numero(n) + " " + (n === 1 ? um : varios));
    link.href = base + "/" + chave;
    if (aba === chave) link.setAttribute("aria-current", "page");
    link.addEventListener("click", (e) => {
      e.preventDefault();
      location.replace(link.href);
    });
    abas.append(link);
  }

  coluna.append(cab, abas);

  const lista = aba === "seguidores" ? seguidores : seguindo;
  if (!lista.length) {
    const vazio = aba === "seguidores"
      ? ["Seguidores", eu ? "Você verá aqui todas as pessoas que seguem você." : "Ninguém segue este perfil ainda."]
      : ["Seguindo", eu ? "Quando você seguir pessoas, elas aparecerão aqui." : "Este perfil ainda não segue ninguém."];
    coluna.append(aviso("fa-solid fa-user-group", ...vazio));
  } else {
    const ul = el("ul", "conexoes-lista");
    // você primeiro, depois em ordem alfabética
    const ordenada = [...lista].sort((a, b) => {
      if (a === meuUid) return -1;
      if (b === meuUid) return 1;
      return (perfis.get(a)?.username || "").localeCompare(perfis.get(b)?.username || "");
    });
    for (const outro of ordenada) ul.append(criarLinhaConexao(outro, eu && aba === "seguindo"));
    coluna.append(ul);
  }
  conteudo.replaceChildren(coluna);
}

function criarLinhaConexao(uid, podeDeixarDeSeguir) {
  const autor = autorDe(uid);
  const perfil = perfis.get(uid);
  const li = el("li", "conexao");

  const link = el("a", "conexao-pessoa");
  link.href = "#/u/" + encodeURIComponent(uid);
  const textos = el("span", "conexao-textos");
  textos.append(el("b", null, autor.username));
  const detalhe = uid === meuUid ? "Você" : perfil?.nome;
  if (detalhe) textos.append(el("span", null, detalhe));
  link.append(criarAvatar(autor, 54), textos);

  const verPerfil = botaoTexto("Ver perfil", "btn-cinza conexao-botao", () => {
    location.hash = "#/u/" + encodeURIComponent(uid);
  });

  li.append(link, verPerfil);
  if (podeDeixarDeSeguir) {
    li.append(botaoIcone("fa-solid fa-xmark", "Deixar de seguir " + autor.username, () => {
      abrirOpcoes({
        titulo: "Deixar de seguir @" + autor.username + "?",
        itens: [{ rotulo: "Deixar de seguir", perigo: true, acao: () => alternarSeguir(uid) }]
      });
    }, "btn-acao conexao-remover"));
  }
  return li;
}

// ══════════════════ REELS ══════════════════
// Um vídeo por tela, rolando para cima. Diferente das outras telas, esta não é refeita a cada
// dado novo (o vídeo recomeçaria): só os números, a legenda e a lista são atualizados.
let telaReels = null; // { chave, caixa, cartoes: Map(id → cartão), ativo, observador }
let reelsComSom = true;
const videosBaixados = new Map(); // id do reel → promessa da URL do vídeo; os mais recentes no fim

function esquecerVideos() {
  for (const promessa of videosBaixados.values()) promessa.then(URL.revokeObjectURL, () => {});
  videosBaixados.clear();
  telaReels = null;
}

function baixarVideo(p) {
  let promessa = videosBaixados.get(p.id);
  if (!promessa) {
    promessa = Promise.all(Array.from({ length: p.partes }, (_, n) => getDoc(doc(db, COL_REELS, p.id, "partes", String(n)))))
      .then(partes => {
        if (partes.some(x => !x.exists())) throw new Error("Falta uma parte do vídeo");
        return URL.createObjectURL(new Blob(partes.map(x => x.data().dados.toUint8Array()), { type: p.tipo }));
      });
    promessa.catch(() => videosBaixados.delete(p.id)); // tenta de novo na próxima vez
  }
  videosBaixados.delete(p.id);
  videosBaixados.set(p.id, promessa);
  // guarda só os últimos, para não encher a memória do celular
  for (const [id, antiga] of videosBaixados) {
    if (videosBaixados.size <= 6) break;
    videosBaixados.delete(id);
    telaReels?.cartoes.get(id)?.soltar();
    antiga.then(URL.revokeObjectURL, () => {});
  }
  return promessa;
}

// Publicações do perfil, como no Instagram: 3 colunas, todas do mesmo tamanho e em ordem
function criarGradePosts(lista) {
  const grade = el("div", "grade-posts");
  for (const p of lista) {
    const item = el("a", "grade-post");
    item.href = linkDe(p);
    item.setAttribute("aria-label", "Publicação de " + autorDe(p.uid).username);
    item.append(imagemDoPost(p, "perfil"));
    grade.append(item);
  }
  return grade;
}

function criarGradeReels(lista) {
  const grade = el("div", "grade-reels");
  for (const p of lista) {
    const item = el("a", "grade-reel");
    item.href = linkDe(p);
    item.setAttribute("aria-label", "Reel de " + autorDe(p.uid).username);
    const curtidas = el("span", "grade-reel-curtidas");
    curtidas.append(icone("fa-solid fa-heart"), " " + numero((p.curtidoPor || []).length));
    item.append(imagemDoPost(p, "grade"), curtidas);
    grade.append(item);
  }
  return grade;
}

function renderReels(conteudo, id) {
  const aberto = id ? reels.find(p => p.id === id) : null;
  // aberto por um link ou pelo perfil: os da mesma pessoa, começando nele. Pela Pesquisa: todos
  const chave = id || "todos";
  const mesma = telaReels?.chave === chave && conteudo.contains(telaReels.caixa);

  if (!carregouReels) {
    const carregando = el("div", "carregando");
    carregando.append(icone("fa-solid fa-spinner fa-spin"));
    conteudo.replaceChildren(carregando);
    return;
  }
  const uidDaLista = mesma ? telaReels.uid : postVeioDaPesquisa ? null : aberto?.uid;
  const lista = !id ? reels : !mesma && !aberto ? [] : uidDaLista ? reels.filter(p => p.uid === uidDaLista) : reels;
  if (!lista.length) {
    telaReels = null;
    const vazio = el("div", "reels-vazio");
    if (id) {
      vazio.append(criarBarraVoltar("Reels"), aviso("fa-regular fa-face-frown", "Este reel não está disponível",
        "O link pode estar quebrado ou o vídeo foi apagado."));
    } else {
      vazio.append(aviso("fa-regular fa-circle-play", "Nenhum reel ainda", "Os vídeos postados aparecem aqui."),
        botaoTexto("Postar um vídeo", "btn-azul vazio-botao", abrirNovaPublicacao));
    }
    conteudo.replaceChildren(vazio);
    return;
  }

  if (!mesma) {
    const caixa = el("div", "reels");
    caixa.tabIndex = 0;
    caixa.setAttribute("aria-label", "Reels");
    const cab = el("header", "reels-cab");
    if (id) cab.append(botaoIcone("fa-solid fa-chevron-left", "Voltar", voltarTela));
    cab.append(el("h2", null, "Reels"));
    if (!id) cab.append(botaoIcone("fa-regular fa-square-plus", "Criar", abrirNovaPublicacao, "btn-acao reels-criar"));
    const tela = el("div", "reels-tela");
    tela.append(caixa, cab);
    telaReels = { chave, uid: uidDaLista, caixa, cartoes: new Map(), ativo: null };
    const atual = telaReels;
    atual.observador = new IntersectionObserver((entradas) => {
      if (atual !== telaReels) return;
      for (const e of entradas) if (e.isIntersecting) ativarReel(e.target.dataset.reel);
    }, { root: caixa, threshold: 0.6 });
    conteudo.replaceChildren(tela);
  }

  const { caixa, cartoes, observador } = telaReels;
  for (const [idCartao, cartao] of cartoes) {
    if (lista.some(p => p.id === idCartao)) continue;
    observador.unobserve(cartao.raiz);
    cartao.raiz.remove();
    cartoes.delete(idCartao);
  }
  // os que chegam com a tela aberta entram no fim, para não empurrar o que está tocando
  for (const p of lista) {
    let cartao = cartoes.get(p.id);
    if (!cartao) {
      cartao = criarCartaoReel(p);
      cartoes.set(p.id, cartao);
      caixa.append(cartao.raiz);
      observador.observe(cartao.raiz);
    }
    cartao.atualizar(p);
  }
  if (!mesma && aberto) caixa.scrollTop = cartoes.get(aberto.id).raiz.offsetTop;
}

function ativarReel(id) {
  if (telaReels.ativo === id) return;
  telaReels.cartoes.get(telaReels.ativo)?.parar();
  telaReels.ativo = id;
  const cartao = telaReels.cartoes.get(id);
  cartao?.tocar();
  // já deixa o próximo baixado
  const proximo = acharPublicacao(cartao?.raiz.nextElementSibling?.dataset.reel);
  if (proximo) baixarVideo(proximo).catch(() => {});
}

function criarCartaoReel(inicial) {
  const { id } = inicial;
  let p = inicial;
  const raiz = el("section", "reel");
  raiz.dataset.reel = id;
  const quadro = el("div", "reel-quadro");
  const video = el("video", "reel-video");
  video.loop = true;
  video.playsInline = true;
  video.preload = "auto";
  video.poster = p.capa;
  // vídeo em pé preenche a tela, como no Instagram; deitado aparece inteiro
  video.classList.toggle("em-pe", proporcaoDoPost(p) > 1.6);
  const estado = el("div", "reel-estado"); // ícone no meio: carregando ou pausado
  const pop = el("div", "coracao-pop");
  pop.append(icone("fa-solid fa-heart"));
  const som = botaoIcone("fa-solid fa-volume-high", "Som", () => {
    reelsComSom = !reelsComSom;
    aplicarSom();
  }, "reel-som");
  const info = el("div", "reel-info");
  const acoes = el("div", "reel-acoes");
  quadro.append(video, estado, pop, som, info);
  raiz.append(quadro, acoes);

  const souOAtivo = () => telaReels?.ativo === id && raiz.isConnected;
  const mostrarEstado = (classe) => estado.replaceChildren(...(classe ? [icone(classe)] : []));

  function aplicarSom() {
    video.muted = !reelsComSom;
    som.firstChild.className = "fa-solid " + (reelsComSom ? "fa-volume-high" : "fa-volume-xmark");
    som.title = reelsComSom ? "Tirar o som" : "Ativar o som";
    som.setAttribute("aria-label", som.title);
  }

  async function tocar() {
    aplicarSom();
    if (!video.src) {
      mostrarEstado("fa-solid fa-spinner fa-spin");
      try {
        video.src = await baixarVideo(p);
      } catch (erro) {
        console.error("Erro ao baixar o vídeo:", erro);
        mostrarEstado("fa-solid fa-triangle-exclamation");
        return;
      }
    }
    if (!souOAtivo()) return;
    try {
      await video.play();
    } catch (erro) {
      // o navegador só deixa tocar com som depois de um toque na página
      if (erro.name !== "NotAllowedError" || video.muted) {
        if (souOAtivo()) mostrarEstado("fa-solid fa-play");
        return;
      }
      reelsComSom = false;
      aplicarSom();
      await video.play().catch(() => mostrarEstado("fa-solid fa-play"));
    }
  }
  video.addEventListener("playing", () => mostrarEstado(null));
  video.addEventListener("pause", () => { if (souOAtivo()) mostrarEstado("fa-solid fa-play"); });
  video.addEventListener("error", () => {
    if (video.getAttribute("src")) mostrarEstado("fa-solid fa-triangle-exclamation");
  });

  // um toque pausa ou continua; dois curtem
  let esperaToque = null;
  quadro.addEventListener("click", (e) => {
    if (e.target.closest("a, button, .reel-legenda")) return;
    if (esperaToque) {
      clearTimeout(esperaToque);
      esperaToque = null;
      pop.classList.remove("animar");
      void pop.offsetWidth;
      pop.classList.add("animar");
      alternarCurtida(p, true);
      return;
    }
    esperaToque = setTimeout(() => {
      esperaToque = null;
      if (video.paused) tocar();
      else video.pause();
    }, 250);
  });

  function acao(classeIcone, rotulo, texto, aoClicar, classe = "") {
    const b = botaoIcone(classeIcone, rotulo, aoClicar, "reel-acao" + classe);
    if (texto) b.append(el("span", null, texto));
    return b;
  }

  function atualizar(novo) {
    p = novo;
    const autor = autorDe(p.uid);
    const curtidas = p.curtidoPor || [];
    const curti = curtidas.includes(meuUid);
    const comentarios = comentariosPorPost.get(id) || [];

    const curtir = acao(curti ? "fa-solid fa-heart" : "fa-regular fa-heart", curti ? "Descurtir" : "Curtir",
      numero(curtidas.length), () => alternarCurtida(p), curti ? " ativo" : "");
    curtir.setAttribute("aria-pressed", String(curti));
    aplicarAnimacao(curtir.firstChild, "curtir:" + id, 450, "pulo");
    acoes.replaceChildren(
      curtir,
      acao("fa-regular fa-comment", "Comentar", numero(comentarios.length), () => abrirComentarios(id)),
      acao("fa-regular fa-paper-plane", "Copiar link", "", () => copiarLink(p)),
      acao("fa-solid fa-ellipsis", "Mais opções", "", () => abrirOpcoesPost(p))
    );

    const quem = linkPerfil(p.uid, criarAvatar(autor, 32), "reel-quem");
    quem.append(el("b", null, autor.username));
    const legendaAberta = info.querySelector(".reel-legenda.aberta") !== null;
    info.replaceChildren(quem);
    if (p.legenda) {
      const legenda = el("p", "reel-legenda" + (legendaAberta ? " aberta" : ""), p.legenda);
      legenda.addEventListener("click", () => legenda.classList.toggle("aberta"));
      info.append(legenda);
    }
  }

  return {
    raiz,
    atualizar,
    tocar,
    parar() {
      video.pause();
      if (video.src) video.currentTime = 0;
      mostrarEstado(null);
    },
    soltar() {
      video.removeAttribute("src");
      video.load();
    }
  };
}

// sair da aba do navegador pausa; voltar continua
document.addEventListener("visibilitychange", () => {
  const cartao = telaReels?.cartoes.get(telaReels.ativo);
  if (!cartao?.raiz.isConnected || document.querySelector(".modal-overlay.aberto")) return;
  if (document.hidden) cartao.raiz.querySelector("video").pause();
  else cartao.tocar();
});

// ══════════════════ NOTIFICAÇÕES ══════════════════
// Montadas com os dados que o app já recebe: curtidas e comentários nos seus posts e quem segue você.
// Curtidas e seguidores não têm data no banco, então o aparelho anota quando viu cada um (localStorage);
// essa anotação também diz o que ainda não foi visto (o ponto vermelho no coração).
let novasDaVisita = null; // chaves que eram novas quando a tela de notificações foi aberta

function chaveVistas() {
  return "shaogallery_notif_" + meuUid;
}

function lerVistas() {
  try {
    return JSON.parse(localStorage.getItem(chaveVistas())) || null;
  } catch {
    return null;
  }
}

function salvarVistas(vistas) {
  try {
    localStorage.setItem(chaveVistas(), JSON.stringify(vistas));
  } catch { /* navegação anônima sem espaço: só perde o ponto vermelho */ }
}

function montarNotificacoes() {
  const itens = [];
  for (const p of [...posts, ...reels]) {
    if (p.uid !== meuUid) continue;
    for (const uid of p.curtidoPor || []) {
      if (uid !== meuUid && perfis.has(uid)) itens.push({ chave: `c:${p.id}:${uid}`, tipo: "curtida", uid, post: p });
    }
    for (const c of comentariosPorPost.get(p.id) || []) {
      if (c.uid !== meuUid && perfis.has(c.uid)) {
        itens.push({ chave: "m:" + c.id, tipo: "comentario", uid: c.uid, post: p, texto: c.texto, data: c.data });
      }
    }
  }
  for (const uid of seguidoresDe(meuUid)) {
    if (uid !== meuUid) itens.push({ chave: "s:" + uid, tipo: "seguidor", uid });
  }

  // anota as que apareceram agora; na primeira vez neste aparelho, sem hora conhecida (0)
  const antes = lerVistas();
  const vistas = {};
  const agora = Date.now();
  for (const n of itens) {
    vistas[n.chave] = antes?.[n.chave] || { t: antes ? agora : 0, lida: false };
    n.vista = vistas[n.chave];
    n.quando = n.data?.toMillis ? n.data.toMillis() : n.vista.t;
  }
  salvarVistas(vistas); // também apaga o que sumiu (curtida desfeita, comentário apagado)
  itens.sort((a, b) => b.quando - a.quando);
  return itens;
}

function atualizarAvisoNotificacoes() {
  const temNova = montarNotificacoes().some(n => !n.vista.lida);
  for (const ponto of document.querySelectorAll(".ponto-notif")) ponto.hidden = !temNova;
  const aqui = rotaAtual().tela === "notificacoes";
  for (const i of document.querySelectorAll(".topo-notif i, .menu-notif i")) {
    i.classList.toggle("fa-solid", aqui);
    i.classList.toggle("fa-regular", !aqui);
  }
}

function marcarNotificacoesLidas() {
  const vistas = lerVistas() || {};
  for (const chave in vistas) vistas[chave].lida = true;
  salvarVistas(vistas);
  for (const ponto of document.querySelectorAll(".ponto-notif")) ponto.hidden = true;
}

function renderNotificacoes(conteudo) {
  const itens = montarNotificacoes();
  // guarda quais eram novas (para destacar enquanto a tela estiver aberta) e marca tudo como visto
  novasDaVisita ||= new Set();
  for (const n of itens) if (!n.vista.lida) novasDaVisita.add(n.chave);
  marcarNotificacoesLidas();

  const coluna = el("div", "coluna-notif");
  const cab = el("header", "conexoes-cab");
  cab.append(botaoIcone("fa-solid fa-arrow-left", "Voltar", () => {
    if (history.length > 1) history.back();
    else location.hash = "#/";
  }, "btn-acao"), el("h2", null, "Notificações"));
  coluna.append(cab);

  if (!itens.length) {
    coluna.append(aviso("fa-regular fa-heart", "Atividade nas suas publicações",
      "Quando alguém curtir ou comentar suas fotos, ou começar a seguir você, isso aparecerá aqui."));
    conteudo.replaceChildren(coluna);
    return;
  }

  // curtidas no mesmo post viram uma linha só ("fulano e mais 2 curtiram...")
  const linhas = [];
  const curtidasPorPost = new Map();
  for (const n of itens) {
    if (n.tipo === "curtida") {
      let grupo = curtidasPorPost.get(n.post.id);
      if (!grupo) {
        grupo = { tipo: "curtidas", post: n.post, pessoas: [], chaves: [], quando: n.quando };
        curtidasPorPost.set(n.post.id, grupo);
        linhas.push(grupo);
      }
      grupo.pessoas.push(n.uid);
      grupo.chaves.push(n.chave);
    } else {
      linhas.push({ ...n, chaves: [n.chave] });
    }
  }

  const novas = linhas.filter(l => l.chaves.some(c => novasDaVisita.has(c)));
  const antigas = linhas.filter(l => !novas.includes(l));
  for (const [titulo, grupo] of [["Novas", novas], [novas.length ? "Anteriores" : "", antigas]]) {
    if (!grupo.length) continue;
    if (titulo) coluna.append(el("h3", "notif-secao", titulo));
    const ul = el("ul", "notif-lista");
    for (const l of grupo) ul.append(criarLinhaNotificacao(l, novas.includes(l)));
    coluna.append(ul);
  }
  conteudo.replaceChildren(coluna);
}

function criarLinhaNotificacao(l, nova) {
  const li = el("li", "notif" + (nova ? " nova" : ""));
  const quem = l.tipo === "curtidas" ? l.pessoas[0] : l.uid;
  const autor = autorDe(quem);

  const foto = el("a", "notif-foto");
  foto.href = "#/u/" + encodeURIComponent(quem);
  foto.setAttribute("aria-label", "Perfil de " + autor.username);
  foto.append(criarAvatar(autor, 44));

  const texto = el("p", "notif-texto");
  const nome = (uid) => linkPerfil(uid, autorDe(uid).username, "notif-nome");
  if (l.tipo === "curtidas") {
    texto.append(nome(l.pessoas[0]));
    if (l.pessoas.length === 2) texto.append(" e ", nome(l.pessoas[1]));
    else if (l.pessoas.length > 2) texto.append(" e mais " + plural(l.pessoas.length - 1, "pessoa", "pessoas"));
    texto.append((l.pessoas.length > 1 ? " curtiram " : " curtiu ") + (l.post.reel ? "seu reel." : "sua publicação."));
  } else if (l.tipo === "comentario") {
    texto.append(nome(l.uid), " comentou: ", el("span", "notif-comentario", l.texto));
  } else {
    texto.append(nome(l.uid), " começou a seguir você.");
  }
  // curtidas e seguidores vistos na primeira vez neste aparelho não têm hora conhecida
  if (l.quando) texto.append(" ", criarTempo(l.data || { toDate: () => new Date(l.quando) }, "tempo notif-tempo"));

  li.append(foto, texto);

  if (l.post) {
    const miniatura = el("a", "notif-miniatura");
    miniatura.href = linkDe(l.post);
    miniatura.setAttribute("aria-label", "Ver a publicação");
    miniatura.append(imagemDoPost(l.post, "notif-" + l.chaves[0]));
    li.append(miniatura);
  } else {
    const sigo = (meuPerfil()?.seguindo || []).includes(l.uid);
    li.append(botaoTexto(sigo ? "Seguindo" : "Seguir de volta", (sigo ? "btn-cinza" : "btn-azul") + " notif-botao",
      () => alternarSeguir(l.uid)));
  }
  return li;
}

// ══════════════════ AÇÕES ══════════════════
async function alternarCurtida(p, forcarCurtir = false) {
  const curti = (p.curtidoPor || []).includes(meuUid);
  if (curti && forcarCurtir) return;
  if (!curti) marcarAnimacao("curtir:" + p.id);
  try {
    await updateDoc(doc(db, colecaoDe(p), p.id), {
      curtidoPor: curti ? arrayRemove(meuUid) : arrayUnion(meuUid)
    });
  } catch (e) {
    console.error("Erro ao curtir:", e);
    mostrarToast("Não foi possível " + (curti ? "descurtir." : "curtir."));
  }
}

function curtirComDuploToque(p) {
  marcarAnimacao("pop:" + p.id);
  // anima já, sem esperar o redesenho
  const pop = [...document.querySelectorAll(".post-card")]
    .find(card => card.contains(imagens.get("feed:" + p.id)))?.querySelector(".coracao-pop");
  if (pop) {
    pop.classList.remove("animar");
    void pop.offsetWidth;
    pop.style.animationDelay = "0ms";
    pop.classList.add("animar");
  }
  alternarCurtida(p, true);
}

async function comentar(p, input) {
  const texto = input.value.trim().slice(0, LIMITE_COMENTARIO);
  if (!texto) return;
  const chave = "comentario:" + p.id;
  rascunhos.set(chave, "");
  input.value = "";
  try {
    await addDoc(collection(db, COL_COMENTARIOS), {
      postId: p.id,
      postUid: p.uid,
      uid: meuUid,
      texto,
      data: serverTimestamp()
    });
  } catch (e) {
    console.error("Erro ao comentar:", e);
    rascunhos.set(chave, texto);
    render();
    mostrarToast("Não foi possível publicar o comentário.");
  }
}

async function alternarSeguir(uid) {
  const sigo = (meuPerfil()?.seguindo || []).includes(uid);
  try {
    await updateDoc(doc(db, COL_USUARIOS, meuUid), {
      seguindo: sigo ? arrayRemove(uid) : arrayUnion(uid)
    });
  } catch (e) {
    console.error("Erro ao seguir:", e);
    mostrarToast("Não foi possível " + (sigo ? "deixar de seguir." : "seguir."));
  }
}

async function copiarLink(p) {
  const url = location.origin + location.pathname + linkDe(p);
  try {
    await navigator.clipboard.writeText(url);
    mostrarToast("Link copiado");
  } catch {
    prompt("Copie o link:", url);
  }
}

function abrirOpcoesPost(p) {
  const itens = [];
  if (p.uid === meuUid) {
    itens.push({ rotulo: "Apagar", perigo: true, acao: () => confirmarApagarPost(p) });
  }
  if (rotaAtual().tela !== "post" && !p.reel) {
    itens.push({ rotulo: "Ir para a publicação", acao: () => { location.hash = linkDe(p); } });
  }
  itens.push({ rotulo: "Copiar link", acao: () => copiarLink(p) });
  if (p.uid !== meuUid && perfis.has(p.uid)) {
    itens.push({ rotulo: "Sobre esta conta", acao: () => { location.hash = "#/u/" + encodeURIComponent(p.uid); } });
  }
  abrirOpcoes({ itens });
}

function confirmarApagarPost(p) {
  abrirOpcoes({
    titulo: p.reel ? "Apagar reel?" : "Apagar publicação?",
    texto: p.reel ? "Os comentários dele também serão apagados."
      : "Tem certeza de que deseja apagar esta publicação? Os comentários dela também serão apagados.",
    itens: [{ rotulo: "Apagar", perigo: true, acao: () => apagarPost(p) }]
  });
}

async function apagarPost(p) {
  try {
    // apaga os comentários junto (um lote aceita até 500 operações)
    const ids = (comentariosPorPost.get(p.id) || []).map(c => c.id);
    while (ids.length > 450) {
      const lote = writeBatch(db);
      for (const id of ids.splice(0, 450)) lote.delete(doc(db, COL_COMENTARIOS, id));
      await lote.commit();
    }
    const lote = writeBatch(db);
    for (const id of ids) lote.delete(doc(db, COL_COMENTARIOS, id));
    for (let n = 0; n < (p.partes || 0); n++) lote.delete(doc(db, COL_REELS, p.id, "partes", String(n)));
    lote.delete(doc(db, colecaoDe(p), p.id));
    await lote.commit();
    if (rotaAtual().tela === "post") location.hash = "#/u/" + encodeURIComponent(meuUid);
    mostrarToast(p.reel ? "Reel apagado" : "Publicação apagada");
  } catch (e) {
    console.error("Erro ao apagar:", e);
    mostrarToast("Não foi possível apagar a publicação.");
  }
}

function confirmarApagarComentario(c) {
  abrirOpcoes({
    titulo: "Apagar comentário?",
    itens: [{
      rotulo: "Apagar", perigo: true, acao: async () => {
        try {
          const lote = writeBatch(db);
          lote.delete(doc(db, COL_COMENTARIOS, c.id));
          await lote.commit();
        } catch (e) {
          console.error("Erro ao apagar o comentário:", e);
          mostrarToast("Não foi possível apagar o comentário.");
        }
      }
    }]
  });
}

// ══════════════════ MODAIS ══════════════════
function mostrarModal(modal) {
  clearTimeout(modal.timerFechar);
  modal.classList.remove("fechando");
  modal.classList.add("aberto");
  document.body.classList.add("modal-aberto");
}

// toca a animação de saída e só depois esconde
function esconderModal(modal) {
  if (!modal.classList.contains("aberto") || modal.classList.contains("fechando")) return;
  modal.classList.add("fechando");
  modal.timerFechar = setTimeout(() => {
    modal.classList.remove("aberto", "fechando");
    if (!document.querySelector(".modal-overlay.aberto")) document.body.classList.remove("modal-aberto");
  }, 160);
}

function fecharTodosOsModais() {
  fecharStories();
  fecharComentarios();
  fecharNovaPublicacao(true);
  fecharModalPerfil();
  esconderModal(document.getElementById("modal-opcoes"));
}

// clicar no fundo escuro fecha
for (const [id, fechar] of [
  ["modal-publicar", () => fecharNovaPublicacao()],
  ["modal-perfil", () => fecharModalPerfil()],
  ["modal-opcoes", () => esconderModal(document.getElementById("modal-opcoes"))],
  ["modal-comentarios", () => fecharComentarios()]
]) {
  document.getElementById(id).addEventListener("click", (e) => {
    if (e.target === e.currentTarget) fechar();
  });
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const opcoes = document.getElementById("modal-opcoes");
  if (opcoes.classList.contains("aberto")) esconderModal(opcoes);
  else if (visor) sairDosStories();
  else if (cameraAberta) fecharCamera();
  else if (document.getElementById("modal-publicar").classList.contains("aberto")) fecharNovaPublicacao();
  else if (comentariosAbertos) fecharComentarios();
  else fecharModalPerfil();
});

// Lista de opções no meio da tela (como a do Instagram), com "Cancelar" no fim
function abrirOpcoes({ titulo, texto, itens }) {
  const caixa = document.getElementById("opcoes-caixa");
  const modal = document.getElementById("modal-opcoes");
  caixa.replaceChildren();
  if (titulo) {
    const topo = el("div", "opcoes-topo");
    topo.append(el("h2", null, titulo));
    if (texto) topo.append(el("p", null, texto));
    caixa.append(topo);
  }
  for (const item of [...itens, { rotulo: "Cancelar" }]) {
    const b = botaoTexto(item.rotulo, "opcao" + (item.perigo ? " perigo" : ""), () => {
      esconderModal(modal);
      item.acao?.();
    });
    caixa.append(b);
  }
  mostrarModal(modal);
  caixa.querySelector("button")?.focus();
}

// Botões com data-acao (menu e topo)
document.addEventListener("click", (e) => {
  const alvo = e.target.closest("[data-acao]");
  if (!alvo) return;
  if (alvo.dataset.acao === "nova-publicacao") abrirNovaPublicacao();
  else if (alvo.dataset.acao === "sair") sair();
});

// ══════════════════ NOVA PUBLICAÇÃO ══════════════════
let fotoNova = null; // data URL JPEG da foto escolhida
let videoNovo = null; // { arquivo, url } quando a pessoa escolhe um vídeo: vai para o Reels
let publicando = false;
let envioCancelado = false;
let tipoNovo = "post"; // "post" ou "story"

function abrirNovaPublicacao(tipo) {
  tipoNovo = tipo === "story" ? "story" : "post"; // nos cliques diretos, "tipo" é o evento
  for (const v of document.querySelectorAll(".reel-video")) v.pause();
  mostrarPassoPublicar();
  mostrarModal(document.getElementById("modal-publicar"));
}

function mostrarPassoPublicar() {
  const temFoto = !!fotoNova || !!videoNovo;
  const story = tipoNovo === "story";
  document.getElementById("titulo-publicar").textContent = story ? "Criar story" : videoNovo ? "Novo reel" : "Criar nova publicação";
  document.getElementById("publicar-escolher-texto").textContent = story ? "Arraste a foto aqui" : "Arraste a foto ou o vídeo aqui";
  document.getElementById("input-imagem").accept = story ? "image/*" : "image/*,video/*";
  document.getElementById("previa-img").hidden = !!videoNovo;
  document.getElementById("previa-video").hidden = !videoNovo;
  document.getElementById("btn-trocar-foto").textContent = videoNovo ? "Trocar vídeo" : "Trocar foto";
  document.getElementById("publicar-tipos").hidden = temFoto || cameraAberta;
  for (const b of document.querySelectorAll("#publicar-tipos button")) {
    b.setAttribute("aria-pressed", String(b.dataset.tipo === tipoNovo));
  }
  document.getElementById("legenda").hidden = story; // story não tem legenda
  document.getElementById("contador-legenda").hidden = story;
  document.getElementById("btn-compartilhar").textContent = textoBotaoPostar();
  document.getElementById("modal-publicar").querySelector(".modal-box").classList.toggle("de-story", story);
  document.getElementById("publicar-escolher").hidden = temFoto || cameraAberta;
  document.getElementById("publicar-camera").hidden = temFoto || !cameraAberta;
  document.getElementById("publicar-legenda").hidden = !temFoto;
  document.getElementById("btn-compartilhar").hidden = !temFoto;
  document.getElementById("modal-publicar").querySelector(".modal-box").classList.toggle("com-foto", temFoto);
  const quem = document.getElementById("publicar-quem");
  quem.replaceChildren(criarAvatar({ ...meuPerfil(), uid: meuUid }, 28), el("b", null, meuPerfil()?.username || ""));
  atualizarContadorLegenda();
  if (temFoto) document.getElementById(story ? "btn-compartilhar" : "legenda").focus();
}

function textoBotaoPostar() {
  return tipoNovo === "story" ? "Postar no story" : videoNovo ? "Postar no Reels" : "Postar";
}

document.getElementById("publicar-tipos").addEventListener("click", (e) => {
  const tipo = e.target.closest("button")?.dataset.tipo;
  if (!tipo) return;
  tipoNovo = tipo;
  mostrarPassoPublicar();
});

// fechar no X: com foto escolhida, pergunta antes de descartar
function fecharNovaPublicacao(semPerguntar = false) {
  const modal = document.getElementById("modal-publicar");
  if (!modal.classList.contains("aberto")) return;
  if (((fotoNova && !publicando) || videoNovo) && !semPerguntar) {
    abrirOpcoes({
      titulo: tipoNovo === "story" ? "Descartar story?" : videoNovo ? "Descartar vídeo?" : "Descartar publicação?",
      texto: publicando ? "O envio do vídeo será cancelado." : "Se você sair, as edições não serão salvas.",
      itens: [{ rotulo: "Descartar", perigo: true, acao: () => fecharNovaPublicacao(true) }]
    });
    return;
  }
  envioCancelado = true; // só interrompe se ainda houver um vídeo sendo enviado
  document.getElementById("previa-video").pause();
  fecharCamera(false);
  esconderModal(modal);
  setTimeout(limparNovaPublicacao, 170);
}

function descartarVideoNovo() {
  if (!videoNovo) return;
  URL.revokeObjectURL(videoNovo.url);
  videoNovo = null;
  document.getElementById("previa-video").removeAttribute("src");
  document.getElementById("previa-video").load();
}

function limparNovaPublicacao() {
  fotoNova = null;
  descartarVideoNovo();
  document.getElementById("legenda").value = "";
  document.getElementById("previa-img").removeAttribute("src");
  mostrarPassoPublicar();
}

function atualizarContadorLegenda() {
  const n = document.getElementById("legenda").value.length;
  document.getElementById("contador-legenda").textContent = `${numero(n)}/${numero(LIMITE_LEGENDA)}`;
}

async function usarFotoNova(arquivo) {
  if (!arquivo) return;
  if (ehVideo(arquivo)) {
    if (tipoNovo === "story") {
      mostrarToast("No story, só foto. Para vídeo, use Publicação.");
      return;
    }
    videoNovo = { arquivo, url: URL.createObjectURL(arquivo) };
    const previa = document.getElementById("previa-video");
    previa.src = videoNovo.url;
    previa.muted = true;
    previa.play().catch(() => {});
    mostrarPassoPublicar();
    return;
  }
  if (!pareceImagem(arquivo)) {
    mostrarToast("Escolha uma foto ou um vídeo.");
    return;
  }
  const escolher = document.getElementById("publicar-escolher");
  const tipo = tipoNovo;
  escolher.classList.add("processando");
  try {
    fotoNova = await reduzirImagem(arquivo, { inteira: tipo === "story" });
    tipoNovo = tipo; // se trocou de aba enquanto a foto abria, vale a de quando escolheu
    document.getElementById("previa-img").src = fotoNova;
    mostrarPassoPublicar();
  } catch (erro) {
    console.error("Erro ao abrir a imagem:", erro);
    alert(mensagemErroImagem(arquivo));
  } finally {
    escolher.classList.remove("processando");
  }
}

async function compartilhar() {
  if (publicando) return;
  if (videoNovo) {
    compartilharReel();
    return;
  }
  if (!fotoNova) return;
  const legenda = document.getElementById("legenda").value.trim().slice(0, LIMITE_LEGENDA);
  const botao = document.getElementById("btn-compartilhar");
  const story = tipoNovo === "story";
  publicando = true;
  botao.disabled = true;
  botao.textContent = "Postando…";
  try {
    if (story) {
      await addDoc(collection(db, COL_STORIES), { uid: meuUid, imagem: fotoNova, data: serverTimestamp() });
    } else {
      await addDoc(collection(db, COL_POSTS), {
        uid: meuUid,
        legenda,
        imagem: fotoNova,
        data: serverTimestamp(),
        curtidoPor: []
      });
    }
    fecharNovaPublicacao(true);
    mostrarConfirmacao(story ? "Story compartilhado" : "Publicação compartilhada");
    if (rotaAtual().tela !== "feed") location.hash = "#/";
    window.scrollTo(0, 0);
  } catch (e) {
    console.error("Erro ao publicar:", e);
    alert("Não foi possível compartilhar: " + e.message);
  } finally {
    publicando = false;
    botao.disabled = false;
    botao.textContent = textoBotaoPostar();
  }
}

document.getElementById("btn-fechar-publicar").addEventListener("click", () => fecharNovaPublicacao());
document.getElementById("btn-compartilhar").addEventListener("click", compartilhar);
document.getElementById("legenda").addEventListener("input", atualizarContadorLegenda);
document.getElementById("legenda").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    compartilhar();
  }
});
document.getElementById("btn-trocar-foto").addEventListener("click", () => {
  // volta para a tela de escolher (galeria ou câmera)
  if (publicando) return;
  fotoNova = null;
  descartarVideoNovo();
  document.getElementById("previa-img").removeAttribute("src");
  mostrarPassoPublicar();
});
for (const id of ["input-imagem", "input-camera"]) {
  document.getElementById(id).addEventListener("change", (e) => {
    const arquivo = e.target.files[0];
    e.target.value = "";
    usarFotoNova(arquivo);
  });
}

// ══════════════════ POSTAR VÍDEO ══════════════════
// Sem o Firebase Storage (plano pago), o vídeo é reduzido aqui no navegador e guardado no
// Firestore em partes. Reduzir leva mais ou menos o tempo do próprio vídeo.
const DURACAO_MAXIMA_VIDEO = 60; // segundos
const TAMANHO_ALVO_VIDEO = 6_000_000;
const TAMANHO_PARTE = 900_000; // as regras aceitam até 10 partes de 900 mil bytes

function ehVideo(arquivo) {
  return arquivo.type ? arquivo.type.startsWith("video/") : /\.(mp4|mov|m4v|webm|3gp)$/i.test(arquivo.name);
}

function esperarEvento(alvo, nome) {
  return new Promise((ok, falha) => {
    const limite = setTimeout(() => falha(new Error("O vídeo não respondeu (" + nome + ")")), 15000);
    alvo.addEventListener(nome, () => { clearTimeout(limite); ok(); }, { once: true });
    alvo.addEventListener("error", () => { clearTimeout(limite); falha(new Error("Vídeo inválido")); }, { once: true });
  });
}

async function abrirVideo(url) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const pronto = esperarEvento(video, "loadeddata");
  video.src = url;
  video.load();
  await pronto;
  if (!video.videoWidth) throw new Error("Arquivo sem imagem");
  // vídeos gravados pelo navegador não dizem a duração até chegar ao fim
  if (video.duration === Infinity) {
    const chegou = esperarEvento(video, "seeked");
    video.currentTime = 1e7;
    await chegou;
  }
  return video;
}

// tamanho com lados pares (exigência dos codificadores), cabendo em 540×960
function tamanhoReduzido(video) {
  const { videoWidth: w, videoHeight: h } = video;
  const escala = Math.min(1, 540 / Math.min(w, h), 960 / Math.max(w, h));
  return [w, h].map(n => Math.max(2, Math.round(n * escala / 2) * 2));
}

async function capturarCapa(video) {
  const chegou = esperarEvento(video, "seeked");
  video.currentTime = Math.min(0.3, (video.duration || 1) / 2);
  await chegou;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = tamanhoReduzido(video);
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const qualidade of [0.75, 0.6, 0.4]) {
    const capa = canvas.toDataURL("image/jpeg", qualidade);
    if (capa.length <= 200000) return capa;
  }
  throw new Error("Capa grande demais");
}

// Vídeo pequeno que todo navegador toca (MP4 com H.264) vai como está. Se tiver a localização
// de onde foi gravado, é refeito, para ela não ir junto
async function prontoParaEnviar(arquivo, duracao) {
  if (arquivo.type !== "video/mp4" || arquivo.size > TAMANHO_ALVO_VIDEO || duracao > DURACAO_MAXIMA_VIDEO + 0.5) return false;
  const conteudo = new TextDecoder("latin1").decode(await arquivo.arrayBuffer());
  return conteudo.includes("avc1") && !/\u00a9xyz|loci|location/i.test(conteudo);
}

const FORMATOS_VIDEO = [
  "video/mp4;codecs=avc1.42E01F,mp4a.40.2",
  "video/mp4;codecs=avc1.42E01F,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4"
];

async function reduzirVideo(url, aoAndar) {
  const formatos = FORMATOS_VIDEO.filter(f => window.MediaRecorder?.isTypeSupported(f));
  let ultimoErro = new Error("Este navegador não consegue preparar vídeos");
  for (const formato of formatos) {
    try {
      return await gravarReduzido(url, formato, aoAndar);
    } catch (erro) {
      if (envioCancelado) throw erro;
      console.warn("Não deu para gravar em " + formato, erro);
      ultimoErro = erro;
    }
  }
  throw ultimoErro;
}

// Toca o vídeo numa tela menor, sem som para quem está postando, e grava o resultado
async function gravarReduzido(url, formato, aoAndar) {
  const video = await abrirVideo(url);
  const duracao = Math.min(DURACAO_MAXIMA_VIDEO, video.duration);
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = tamanhoReduzido(video);
  const contexto = canvas.getContext("2d", { alpha: false });
  const fluxo = canvas.captureStream(30);
  let audio = null;
  let desenhar = null;
  let aoTrocarAba = null;
  let gravador = null;
  try {
    try {
      audio = new AudioContext();
      const saida = audio.createMediaStreamDestination();
      audio.createMediaElementSource(video).connect(saida); // o som vai só para a gravação
      video.muted = false;
      await Promise.race([audio.resume(), new Promise(r => setTimeout(r, 1000))]);
      if (audio.state === "running") fluxo.addTrack(saida.stream.getAudioTracks()[0]);
    } catch (erro) {
      console.warn("Vídeo sem som:", erro);
    }

    if (video.currentTime > 0) {
      const chegou = esperarEvento(video, "seeked");
      video.currentTime = 0;
      await chegou;
    }
    gravador = new MediaRecorder(fluxo, {
      mimeType: formato,
      videoBitsPerSecond: Math.round(Math.min(1_500_000, TAMANHO_ALVO_VIDEO * 8 / Math.max(1, duracao) - 96_000)),
      audioBitsPerSecond: 96_000
    });
    const pedacos = [];
    gravador.ondataavailable = (e) => { if (e.data.size) pedacos.push(e.data); };
    contexto.drawImage(video, 0, 0, canvas.width, canvas.height);

    await new Promise((ok, falha) => {
      gravador.onstop = ok;
      gravador.onerror = (e) => falha(e.error || new Error("Erro ao gravar"));
      // com a aba escondida o navegador para de desenhar: pausa e continua na volta
      aoTrocarAba = () => {
        if (gravador.state === "inactive") return;
        if (document.hidden) { video.pause(); gravador.pause(); }
        else { gravador.resume(); video.play().catch(falha); }
      };
      document.addEventListener("visibilitychange", aoTrocarAba);
      gravador.start(1000);
      video.play().catch(falha);
      let parado = 0, ultimo = -1;
      desenhar = setInterval(() => {
        if (envioCancelado) { falha(new Error("Cancelado")); return; }
        if (gravador.state !== "recording") return;
        contexto.drawImage(video, 0, 0, canvas.width, canvas.height);
        aoAndar(Math.min(1, video.currentTime / duracao));
        parado = video.currentTime === ultimo ? parado + 1 : 0;
        ultimo = video.currentTime;
        if (video.ended || video.currentTime >= duracao) gravador.stop();
        else if (parado > 300) falha(new Error("O vídeo parou de tocar"));
      }, 33);
    });
    return new Blob(pedacos, { type: formato.split(";")[0] });
  } finally {
    clearInterval(desenhar);
    document.removeEventListener("visibilitychange", aoTrocarAba);
    if (gravador && gravador.state !== "inactive") gravador.stop();
    video.pause();
    video.removeAttribute("src");
    for (const trilha of fluxo.getTracks()) trilha.stop();
    audio?.close();
  }
}

async function compartilharReel() {
  const { arquivo, url } = videoNovo;
  const legenda = document.getElementById("legenda").value.trim().slice(0, LIMITE_LEGENDA);
  const botao = document.getElementById("btn-compartilhar");
  const etapa = (texto, fracao) => { botao.textContent = `${texto} ${Math.round(fracao * 100)}%`; };
  publicando = true;
  envioCancelado = false;
  botao.disabled = true;
  botao.textContent = "Preparando…";
  document.getElementById("previa-video").pause();
  const id = doc(collection(db, COL_REELS)).id;
  const enviadas = [];
  try {
    let capa, duracao;
    try {
      const video = await abrirVideo(url);
      duracao = video.duration;
      capa = await capturarCapa(video);
      video.removeAttribute("src");
    } catch (erro) {
      console.error("Erro ao abrir o vídeo:", erro);
      alert("Este navegador não conseguiu abrir o vídeo. Tente outro, de preferência MP4.");
      return;
    }
    if (duracao > DURACAO_MAXIMA_VIDEO + 0.5) mostrarToast("Só os primeiros 60 segundos vão para o Reels.");
    const pronto = await prontoParaEnviar(arquivo, duracao)
      ? arquivo
      : await reduzirVideo(url, (f) => etapa("Preparando vídeo…", f));

    const bytes = new Uint8Array(await pronto.arrayBuffer());
    const partes = Math.ceil(bytes.length / TAMANHO_PARTE);
    if (!partes || partes > 10) throw new Error("O vídeo ficou grande demais. Tente um mais curto.");
    for (let n = 0; n < partes; n++) {
      if (envioCancelado) throw new Error("Cancelado");
      etapa("Enviando…", n / partes);
      const ref = doc(db, COL_REELS, id, "partes", String(n));
      enviadas.push(ref);
      await setDoc(ref, {
        uid: meuUid,
        dados: Bytes.fromUint8Array(bytes.slice(n * TAMANHO_PARTE, (n + 1) * TAMANHO_PARTE))
      });
    }
    if (envioCancelado) throw new Error("Cancelado");
    // o reel só aparece para os outros depois que o vídeo inteiro chegou
    await setDoc(doc(db, COL_REELS, id), {
      uid: meuUid,
      legenda,
      capa,
      tipo: pronto.type,
      partes,
      data: serverTimestamp(),
      curtidoPor: []
    });
    fecharNovaPublicacao(true);
    mostrarConfirmacao("Reel compartilhado");
    telaReels = null; // monta a aba de novo, com o vídeo novo em cima
    if (location.hash === "#/reels") render();
    else location.hash = "#/reels";
  } catch (e) {
    for (const ref of enviadas) deleteDoc(ref).catch(() => {}); // não deixa partes soltas no banco
    if (!envioCancelado) {
      console.error("Erro ao postar o vídeo:", e);
      alert("Não foi possível postar o vídeo: " + e.message);
    }
  } finally {
    publicando = false;
    botao.disabled = false;
    botao.textContent = textoBotaoPostar();
  }
}

// ══════════════════ TIRAR FOTO ══════════════════
// No celular, o input com capture abre o app de câmera do aparelho.
// No computador, a webcam aparece dentro da janela, com o botão de disparo.
let cameraAberta = false;
let streamCamera = null;
let ladoCamera = "user"; // "user" (frontal) ou "environment" (traseira)

const ehCelular = () => matchMedia("(pointer: coarse)").matches;

document.getElementById("btn-tirar-foto").addEventListener("click", () => {
  if (ehCelular() || !navigator.mediaDevices?.getUserMedia) {
    document.getElementById("input-camera").click();
  } else {
    abrirCamera();
  }
});

async function abrirCamera() {
  cameraAberta = true;
  mostrarPassoPublicar();
  await ligarCamera();
}

async function ligarCamera() {
  const video = document.getElementById("camera-video");
  const disparo = document.getElementById("btn-camera-disparo");
  pararStream();
  disparo.disabled = true;
  mostrarAvisoCamera("Abrindo a câmera…");
  try {
    streamCamera = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: ladoCamera, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    });
    if (!cameraAberta) { pararStream(); return; } // fechou enquanto abria
    video.srcObject = streamCamera;
    await video.play().catch(() => {});
    // a frontal aparece espelhada, como num espelho
    const config = streamCamera.getVideoTracks()[0]?.getSettings() || {};
    video.classList.toggle("espelhado", (config.facingMode || ladoCamera) !== "environment");
    mostrarAvisoCamera("");
    disparo.disabled = false;
    // só mostra "trocar de câmera" quando há mais de uma
    const dispositivos = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    document.getElementById("btn-camera-virar").hidden =
      dispositivos.filter(d => d.kind === "videoinput").length < 2;
  } catch (erro) {
    console.error("Erro ao abrir a câmera:", erro);
    const mensagens = {
      NotAllowedError: "O navegador não deixou usar a câmera. Libere o acesso no cadeado ao lado do endereço do site e tente de novo.",
      NotFoundError: "Nenhuma câmera foi encontrada neste aparelho.",
      NotReadableError: "A câmera está sendo usada por outro programa. Feche-o e tente de novo.",
      OverconstrainedError: "Esta câmera não está disponível. Tente a outra."
    };
    mostrarAvisoCamera(mensagens[erro?.name] || "Não foi possível abrir a câmera.");
  }
}

function mostrarAvisoCamera(texto) {
  const aviso = document.getElementById("camera-aviso");
  aviso.textContent = texto;
  aviso.hidden = !texto;
}

function pararStream() {
  if (streamCamera) {
    for (const trilha of streamCamera.getTracks()) trilha.stop();
    streamCamera = null;
  }
  document.getElementById("camera-video").srcObject = null;
}

// fecha a câmera e, se pedido, volta para a tela de escolher
function fecharCamera(voltar = true) {
  if (!cameraAberta && !streamCamera) return;
  cameraAberta = false;
  pararStream();
  if (voltar) mostrarPassoPublicar();
}

document.getElementById("btn-camera-cancelar").addEventListener("click", () => fecharCamera());

document.getElementById("btn-camera-virar").addEventListener("click", () => {
  ladoCamera = ladoCamera === "user" ? "environment" : "user";
  ligarCamera();
});

document.getElementById("btn-camera-disparo").addEventListener("click", () => {
  const video = document.getElementById("camera-video");
  if (!streamCamera || !video.videoWidth) return;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  // só a prévia é espelhada; a foto sai sem espelhar, com textos legíveis (como no Instagram)
  canvas.getContext("2d").drawImage(video, 0, 0);
  // flash rápido na tela
  const visor = document.querySelector(".camera-visor");
  visor.classList.remove("flash");
  void visor.offsetWidth;
  visor.classList.add("flash");
  canvas.toBlob((blob) => {
    if (!blob) return;
    fecharCamera(false);
    usarFotoNova(new File([blob], "foto.jpg", { type: "image/jpeg" }));
  }, "image/jpeg", 0.92);
});

// a câmera desliga se a pessoa sair da aba
document.addEventListener("visibilitychange", () => {
  if (document.hidden && cameraAberta) fecharCamera();
});

// arrastar a foto para a área de escolha (no computador)
const areaEscolher = document.getElementById("publicar-escolher");
areaEscolher.addEventListener("dragover", (e) => {
  e.preventDefault();
  areaEscolher.classList.add("arrastando");
});
areaEscolher.addEventListener("dragleave", () => areaEscolher.classList.remove("arrastando"));
areaEscolher.addEventListener("drop", (e) => {
  e.preventDefault();
  areaEscolher.classList.remove("arrastando");
  usarFotoNova(e.dataTransfer.files[0]);
});

// ══════════════════ LER IMAGENS ESCOLHIDAS ══════════════════
// Algumas galerias de celular entregam o arquivo sem tipo; só recusa quando o tipo existe e não é de imagem
function pareceImagem(arquivo) {
  return !arquivo.type || arquivo.type.startsWith("image/");
}

function ehHeic(arquivo) {
  return /hei[cf]/i.test(arquivo.type) || /\.hei[cf]$/i.test(arquivo.name);
}

// Tenta createImageBitmap e, se falhar (fotos muito grandes, navegadores antigos),
// usa um <img>. Devolve { fonte, largura, altura, fechar }.
async function abrirImagem(arquivo) {
  try {
    const bitmap = await createImageBitmap(arquivo);
    return { fonte: bitmap, largura: bitmap.width, altura: bitmap.height, fechar: () => bitmap.close?.() };
  } catch (erroBitmap) {
    console.warn("createImageBitmap falhou, tentando <img>:", erroBitmap);
  }
  const url = URL.createObjectURL(arquivo);
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
  } catch (erro) {
    URL.revokeObjectURL(url);
    throw erro;
  }
  return { fonte: img, largura: img.naturalWidth, altura: img.naturalHeight, fechar: () => URL.revokeObjectURL(url) };
}

function mensagemErroImagem(arquivo) {
  return ehHeic(arquivo)
    ? "Este navegador não abre fotos HEIC. No iPhone, use Ajustes › Câmera › Formatos › Mais compatível, ou envie um print da foto."
    : "Não foi possível usar essa imagem. Tente uma foto JPG ou PNG.";
}

// Sem o Firebase Storage (exige o plano pago Blaze), a foto vai dentro do próprio
// post: no máximo 1080px de largura, em JPEG de até uns 400 mil caracteres.
// Como no Instagram, fotos muito altas são cortadas em 4:5 e muito largas em 1,91:1.
// Nos stories a foto vai inteira, sem corte, com até 1920px de altura.
const LADO_MAXIMO_IMAGEM = 1080;
const ALTURA_MAXIMA_IMAGEM = 1920;
const TAMANHO_MAXIMO_IMAGEM = 400000; // as regras aceitam até 500 mil

async function reduzirImagem(arquivo, { inteira = false } = {}) {
  const imagem = await abrirImagem(arquivo);
  try {
    let { largura: w, altura: h } = imagem;
    let sx = 0, sy = 0;
    const proporcao = w / h;
    if (inteira) {
      // sem corte
    } else if (proporcao < 4 / 5) {
      const novaAltura = w * 5 / 4;
      sy = (h - novaAltura) / 2;
      h = novaAltura;
    } else if (proporcao > 1.91) {
      const novaLargura = h * 1.91;
      sx = (w - novaLargura) / 2;
      w = novaLargura;
    }
    let escala = Math.min(1, LADO_MAXIMO_IMAGEM / w, ALTURA_MAXIMA_IMAGEM / h);
    // tenta qualidades menores e, se não bastar, diminui o tamanho
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w * escala));
      canvas.height = Math.max(1, Math.round(h * escala));
      const contexto = canvas.getContext("2d");
      contexto.fillStyle = "#ffffff"; // fundo para imagens com transparência
      contexto.fillRect(0, 0, canvas.width, canvas.height);
      contexto.drawImage(imagem.fonte, sx, sy, w, h, 0, 0, canvas.width, canvas.height);
      for (const qualidade of [0.85, 0.72, 0.6]) {
        const url = canvas.toDataURL("image/jpeg", qualidade);
        if (url.length <= TAMANHO_MAXIMO_IMAGEM) return url;
      }
      escala *= 0.75;
    }
  } finally {
    imagem.fechar();
  }
  throw new Error("Imagem grande demais mesmo depois de reduzida");
}

// Recorta a foto de perfil no centro, reduz para 320×320 e converte para JPEG
async function reduzirFoto(arquivo) {
  const imagem = await abrirImagem(arquivo);
  const lado = Math.min(imagem.largura, imagem.altura);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 320;
  const contexto = canvas.getContext("2d");
  contexto.fillStyle = "#ffffff";
  contexto.fillRect(0, 0, 320, 320);
  contexto.drawImage(imagem.fonte, (imagem.largura - lado) / 2, (imagem.altura - lado) / 2, lado, lado, 0, 0, 320, 320);
  imagem.fechar();
  for (const qualidade of [0.85, 0.7, 0.5]) {
    const url = canvas.toDataURL("image/jpeg", qualidade);
    if (url.length <= 150000) return url;
  }
  throw new Error("Foto grande demais mesmo depois de reduzida");
}

// ══════════════════ EDITAR PERFIL ══════════════════
let fotoEditada; // undefined = não mexeu; null = remover; string = foto nova
let fotoNaPrevia = null;

function abrirEditarPerfil() {
  const perfil = meuPerfil() || {};
  document.getElementById("edit-nome").value = perfil.nome || "";
  document.getElementById("edit-username").value = perfil.username || "";
  document.getElementById("edit-bio").value = perfil.bio || "";
  fotoEditada = undefined;
  mostrarPreviewFoto(perfil.foto);
  mostrarErroPerfil("");
  avisarUsernamePerfil();

  mostrarModal(document.getElementById("modal-perfil"));
  document.getElementById("edit-nome").focus();
}

function fecharModalPerfil() {
  esconderModal(document.getElementById("modal-perfil"));
}

function usernameDeOutro(username) {
  return [...perfis.entries()].some(([uid, p]) => uid !== meuUid && p.username === username);
}

// Enquanto a pessoa digita, avisa se o @ já é de alguém
function avisarUsernamePerfil() {
  const input = document.getElementById("edit-username");
  const aviso = document.getElementById("aviso-username");
  const username = limparUsername(input.value);
  const indisponivel = usernameDeOutro(username);
  aviso.textContent = indisponivel ? textoIndisponivel(username) : "Letras minúsculas, números, ponto e _ (até 30).";
  aviso.classList.toggle("indisponivel", indisponivel);
  input.setAttribute("aria-invalid", String(indisponivel));
}

function mostrarErroPerfil(texto) {
  const erro = document.getElementById("erro-perfil");
  erro.textContent = texto;
  erro.hidden = !texto;
}

function mostrarPreviewFoto(foto) {
  fotoNaPrevia = foto || null;
  document.getElementById("preview-foto").replaceChildren(criarAvatar({ foto: fotoNaPrevia }, 56));
  document.getElementById("btn-remover-foto").hidden = !fotoNaPrevia;
  document.getElementById("editar-foto-nome").textContent =
    limparUsername(document.getElementById("edit-username").value) || "seu perfil";
}

document.getElementById("edit-username").addEventListener("input", () => {
  mostrarPreviewFoto(fotoNaPrevia);
  mostrarErroPerfil("");
  avisarUsernamePerfil();
});

document.getElementById("input-foto").addEventListener("change", async (e) => {
  const arquivo = e.target.files[0];
  e.target.value = "";
  if (!arquivo) return;
  if (!pareceImagem(arquivo)) {
    mostrarToast("Escolha um arquivo de imagem.");
    return;
  }
  try {
    fotoEditada = await reduzirFoto(arquivo);
    mostrarPreviewFoto(fotoEditada);
  } catch (erro) {
    console.error("Erro ao abrir a foto:", erro);
    alert(mensagemErroImagem(arquivo));
  }
});

document.getElementById("btn-remover-foto").addEventListener("click", () => {
  fotoEditada = null;
  mostrarPreviewFoto(null);
});

document.getElementById("btn-fechar-perfil").addEventListener("click", fecharModalPerfil);

document.getElementById("btn-salvar-perfil").addEventListener("click", async () => {
  const nome = document.getElementById("edit-nome").value.trim().slice(0, 50);
  const username = limparUsername(document.getElementById("edit-username").value);
  const bio = document.getElementById("edit-bio").value.trim().slice(0, 150);
  mostrarErroPerfil("");

  if (!USERNAME_VALIDO.test(username)) {
    mostrarErroPerfil("O nome de usuário pode ter até 30 caracteres: letras minúsculas, números, ponto e _.");
    return;
  }
  if (usernameDeOutro(username)) {
    avisarUsernamePerfil();
    document.getElementById("edit-username").focus();
    return;
  }

  const dados = { nome, username, bio };
  if (fotoEditada !== undefined) dados.foto = fotoEditada === null ? deleteField() : fotoEditada;

  const botao = document.getElementById("btn-salvar-perfil");
  botao.disabled = true;
  botao.textContent = "Salvando…";
  try {
    await setDoc(doc(db, COL_USUARIOS, meuUid), dados, { merge: true });
    sincronizarNomes();
    fecharModalPerfil();
    mostrarConfirmacao("Perfil atualizado");
  } catch (e) {
    console.error("Erro ao salvar o perfil:", e);
    mostrarErroPerfil("Não foi possível salvar o perfil. Tente de novo.");
  } finally {
    botao.disabled = false;
    botao.textContent = "Concluir";
  }
});

// ══════════════════ CONFIRMAÇÃO ══════════════════
// Círculo com as cores do Instagram que se desenha, um ✓ por cima e o texto; some sozinho
function mostrarConfirmacao(texto) {
  document.querySelector(".confirmacao")?.remove();
  const caixa = el("div", "confirmacao");
  caixa.setAttribute("role", "status");
  caixa.innerHTML = `
    <div class="confirmacao-caixa">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <defs>
          <linearGradient id="grad-confirmacao" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stop-color="#feda75"/><stop offset=".3" stop-color="#fa7e1e"/>
            <stop offset=".55" stop-color="#d62976"/><stop offset=".8" stop-color="#962fbf"/>
            <stop offset="1" stop-color="#4f5bd5"/>
          </linearGradient>
        </defs>
        <circle class="confirmacao-circulo" cx="50" cy="50" r="44"/>
        <path class="confirmacao-check" d="M30 52 l14 14 l27 -30"/>
      </svg>
    </div>`;
  caixa.querySelector(".confirmacao-caixa").append(el("p", null, texto));
  document.body.append(caixa);
  setTimeout(() => caixa.classList.add("saindo"), 1700);
  setTimeout(() => caixa.remove(), 2100);
}

// o tempo relativo ("2 min") anda sozinho
setInterval(() => {
  for (const t of document.querySelectorAll("#conteudo time[datetime]")) {
    t.textContent = tempoCurto(new Date(t.dateTime));
  }
}, 60000);
