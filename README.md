# Web App de Músicas 🎧

App web de músicas com interface escura estilo Spotify, busca de catálogo
(Deezer + Apple Music), player completo e extensões **Myspoti** que fornecem
o áudio completo — sem prévia de 30 segundos.

Stack simples, **sem dependências**: Node.js ≥ 18 (servidor HTTP nativo) +
HTML/CSS/JS no cliente. Extensões rodam isoladas no servidor, em processo
separado, só nos hosts declarados no manifest e sem cookies.

## Rodar local

```bash
node server.js
# ou
npm start
```

Abra http://localhost:3000 — o servidor pré-instala sozinho as fontes
da reprodução, nesta ordem: **Elbert — Fonte Completa** (extensão
própria, pacote local em `extensions/elbert-fonte-completa/`, sem
precisar de rede), depois as reservas **Melzo — JioSaavn**, **Melzo —
Spotify Pro**, **Melzo Upgrade** e **YouTube Music Download Helper**,
sem SoundCloud. Busque uma música e
toque; na aba **Extensões** dá para ver o diagnóstico, testar,
desativar ou remover, e instalar manualmente as outras da loja —
mas elas não entram na resolução de áudio. Instalações manuais
continuam pedindo confirmação de permissões.

Requisito do sistema: `curl` disponível (usado pelo executor de extensões).

Variáveis (veja `.env.example`): `PORT`, `EXTENSION_TIMEOUT_MS` e
`PREINSTALL_EXTENSIONS` (`0` desliga a pré-instalação automática).
O login Spotify não precisa de nenhuma configuração.

## Conta e login (sem abrir outra guia)

A tela de entrada é rápida e fica dentro do próprio app, estilo
Spotify: campos **nome** e **e-mail** (nunca senha) e botão
**Adicionar conta e entrar**, que cria o perfil local, sincroniza a
biblioteca do aparelho e passa direto para o app. Na Biblioteca, a
conta adicionada aparece com **Sincronizar** e **Sair**.

O botão **Entrar no Spotify** trabalha na **mesma guia**: se o
servidor tiver `SPOTIFY_CLIENT_ID` e `SPOTIFY_REDIRECT_URI`
configurados, ele faz o fluxo oficial de autorização
(`accounts.spotify.com/authorize`, PKCE sem client secret) e o retorno
automático já traz o perfil sincronizado (playlists, artistas
seguidos, álbuns e curtidas), sem nova aba e sem clique extra. Sem
configuração, o botão leva na mesma guia à página oficial de login
`https://accounts.spotify.com/pt-BR/login?continue=https%3A%2F%2Fopen.spotify.com%2F__noul__%2Fintl-pt`
e, ao voltar para o app, a liberação acontece automaticamente.

A senha do Spotify nunca é pedida dentro do app, por segurança — ela
só é digitada na página oficial do Spotify. Tem também **Continuar
sem conta**.

Também há **Entrar no YouTube** na tela de entrada e na Biblioteca.
Ele abre, na mesma guia, o login oficial do Google
(`accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/`).
Ao voltar, o app marca a conta como adicionada neste aparelho e a
Biblioteca mostra esse estado, com **Desfazer** para remover só a
marca local. A senha do Google nunca é pedida no app e nenhum cookie
é capturado. Importante: esse login fica no navegador e não transfere
a sessão para o servidor; sozinho, ele não garante que o YouTube
libere o áudio para a hospedagem.

## Sincronização: oficial + link público + reserva

Na Biblioteca, a seção **Sincronização** mostra os três caminhos e o
estado de cada um:

1. **Oficial — autorização do Spotify**: **Sincronizar com Spotify**
   abre a autorização oficial na mesma guia (OAuth Authorization Code
   com PKCE, sem client secret) e volta já sincronizado com playlists,
   artistas seguidos, álbuns e curtidas. Depois de autorizado, abrir a
   Biblioteca sincroniza automaticamente (no máximo uma vez por minuto).
   Requer a configuração única do dono em
   [`/configurar-sincronizacao`](/configurar-sincronizacao), que detecta
   se já está configurado e guia em 3 passos.
2. **Link do perfil público**: cole
   `https://open.spotify.com/user/seu-usuario` e toque em
   **Sincronizar pelo link**. Sem login e sem configuração, o servidor
   lê só o que a página pública expõe — nome, foto e playlists
   públicas — e importa sem duplicar. Perfil privado/inexistente gera
   erro legível. Artistas seguidos e curtidas privadas não vêm por aqui.
3. **Reserva neste aparelho**: toda sincronização (oficial, link
   público ou link de perfil) guarda a última cópia no aparelho, com
   data, origem e contadores. Reinício/deploy da hospedagem não apaga;
   se o perfil ativo sumir, a reserva volta sozinha ao abrir, e o botão
   **Restaurar reserva** traz de volta manualmente. Sair da conta não
   apaga a reserva.

Extras que continuam valendo:

- **Link de perfil**: abrir o app com `#perfil=<dados>` importa o
  perfil sozinho, sem duplicar, mostra “Sincronizado ✓” e limpa o hash.
  Formatos: `#perfil=<base64url do JSON {displayName, items}>` e
  `#perfil=gz.<base64url do JSON compactado com gzip>`.
- O JSON manual é apenas reserva recolhida em **Opções avançadas**.

## Publicar para testar de verdade

O app precisa de um servidor Node rodando (extensões executam no servidor),
então **GitHub Pages não basta** — ele só serve arquivos estáticos.
Use uma hospedagem de servidor:

### Render (grátis para testar)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy)

Ou manualmente, usando o `render.yaml` deste repositório (Blueprint):
1. Em render.com → **New → Blueprint** → conecte este repositório.
2. O Render lê o `render.yaml`: web service Node, plano **free**,
   `npm start`, health check em `/api/health`. É só confirmar e aplicar.
3. Sem Blueprint: **New → Web Service**, Build Command `npm install --omit=dev`,
   Start Command `npm start`. O Render define `PORT` automaticamente e o
   servidor escuta em `0.0.0.0`.
4. No plano free o serviço dorme sem uso e o disco é temporário (abaixo).

### Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new)

Ou manualmente:
1. railway.app → **New Project → Deploy from GitHub repo** → este repositório.
2. O `railway.json`/`nixpacks.toml` já definem build (Node 20 + `curl`),
   `npm start` e health check em `/api/health`.
3. Gere um domínio público em Settings → Networking → Generate Domain.

### Heroku / outros (Procfile)
O `Procfile` (`web: npm start`) cobre Heroku e plataformas compatíveis.
Garanta Node ≥ 18 e `curl` disponíveis no ambiente.

### Vercel
A Vercel é voltada a funções serverless; este servidor é um processo contínuo
com estado em disco (`data/extensions`), então prefira Render/Railway.
Se for usar Vercel mesmo assim, será preciso adaptar as rotas `/api/*`
para funções e trocar o armazenamento de extensões por um banco/objeto.

> ⚠️ Em hospedagem gratuita o disco costuma ser temporário: extensões
> instaladas somem a cada novo deploy/reinício. Por isso o servidor
> pré-instala automaticamente as fontes (**Elbert — Fonte Completa**
> do pacote local, **Melzo — JioSaavn**, **Melzo — Spotify Pro**,
> **Melzo Upgrade** e **YouTube Music Download Helper**, nesta ordem),
> com log e diagnóstico na loja; se a rede falhar, abrir a loja de
> novo tenta completar. Instalações manuais extras ainda somem sem
> volume persistente.

## Como funciona

- **Busca**: servidor consulta as APIs públicas do Deezer e do iTunes,
  mescla e deduplica. Autopreenchimento enquanto digita.
- **Player estilo Spotify atual**: fundo em gradiente da cor da capa
  para preto, capa grande quadrada arredondada com sombra, título
  negrito/artista cinza com coração à direita, progresso fino branco
  com bolinha e tempos, controles nas proporções do Spotify
  (aleatório/repetir menores com ponto verde quando ativos,
  anterior/próxima médios, play em círculo branco grande), ícones
  inferiores de letra/compartilhar/fila, cartão de letra colorido com
  a cor da capa, miniplayer flutuante arredondado tingido pela capa
  com progresso fino na base, fila, temporizador de sono, velocidade,
  gestos (deslizar p/ baixo minimiza, lados trocam), atalhos de
  teclado (espaço/setas) e Media Session. Sem prévia nunca.
- **Extensões Myspoti**: a fonte principal é a **Elbert — Fonte
  Completa**, extensão própria (MIT, código em
  `extensions/elbert-fonte-completa/`) que combina JioSaavn e YouTube
  Music com casamento rigoroso, qualidade escolhível, cache e
  diagnóstico por fonte. Ela é pré-instalada do pacote local, sem
  rede; **Melzo — JioSaavn**, **Melzo — Spotify Pro**, **Melzo
  Upgrade** e **YouTube Music Download Helper** seguem como reserva
  sequencial. A loja continua com as outras para instalação manual
  por link de repositório GitHub ou ZIP (`manifest.json` + `main.js`),
  sempre com confirmação das permissões antes de rodar — mas instalar
  outra não muda as fontes.
- **Execução isolada**: cada chamada roda em processo filho sem
  `require`/`process`/arquivos; `myspoti.http` é síncrono como na API
  Myspoti, restrito aos hosts declarados, sem cookies/credenciais e com
  bloqueio de endereços privados/locais.
- **Resolução pelo aparelho primeiro**: o navegador do usuário
  busca o áudio (YouTube normal — só o áudio — + JioSaavn) pelo
  **endereço residencial dele**, com a mesma lógica da extensão
  própria adaptada para o cliente (`public/device-resolver.js`),
  sem senha e sem cookies (`credentials: 'omit'`). CORS é
  respeitado: onde o serviço não libera a leitura cross-origin, o
  motivo entra no diagnóstico e o app cai para o **servidor de
  reserva**. Progresso por etapa no player (aparelho → servidor →
  finalizando).
- **Áudio completo (servidor)**: fontes sequenciais, sem corrida e
  sem SoundCloud — **Elbert — Fonte Completa** primeiro (teto 12s;
  dentro dela, JioSaavn e YouTube normal — só o áudio, sem vídeo —
  na ordem do idioma da faixa, com buscas em paralelo), depois as
  reservas em tentativas curtas, dentro de um orçamento total de
  **16s: resolver ou errar em menos de 20s**, com progresso por
  etapa no player. O diagnóstico mostra o tempo e o melhor
  candidato rejeitado de cada fonte. Rejeita prévia/áudio curto,
  remix/versão alterada e duração que não casa. Se nenhuma
  resolver, a tela mostra um **diagnóstico curto por fonte** e
  nada toca — nunca toca prévia.
- **Conta e login**: tela rápida dentro do app com nome/e-mail (nunca
  senha) cria o perfil local e entra direto; **Entrar no Spotify**
  usa a mesma guia — fluxo oficial de autorização com retorno e
  perfil sincronizado quando configurado, ou página oficial de login
  com liberação automática ao voltar. Biblioteca mostra a conta com
  **Sincronizar** e **Sair**; perfil também entra sozinho por link `#perfil=…`; JSON manual é só reserva em Opções avançadas.
- **Offline básico**: service worker guarda a interface; botão ⬇ guarda a
  música atual no cache do navegador.

## Limitações honestas

- Sem `SPOTIFY_CLIENT_ID` configurado, a página oficial de login
  sozinha não libera a leitura dos dados, por segurança do Spotify.
  Nesse caso o perfil entra pelo link `#perfil=…` (automático ao
  abrir) ou pela reserva manual em Opções avançadas. Com a
  configuração única de `/configurar-sincronizacao`, o botão
  **Sincronizar com Spotify** traz o perfil sozinho.
- Biblioteca/perfil ficam no navegador de cada aparelho (sem conta/sincronia).
- Extensões dependem de serviços de terceiros e podem parar de resolver.
- O bloqueio de rede privada valida o hostname; não resolve DNS para
  conferir o IP final (risco de DNS rebinding em ambiente hostil).
- Áudio resolvido é servido pela fonte da extensão; alguns links expiram.

## Estrutura

```
server.js          servidor + APIs (busca, extensões, resolução)
render.yaml        deploy Render (Blueprint, free, health check)
railway.json       deploy Railway (health check, restart)
nixpacks.toml      build Railway (Node 20 + curl)
Procfile           Heroku e compatíveis
.github/workflows/ CI: sintaxe + teste de fumaça health/search
CHANGELOG.md       histórico de versões
lib/spotify.js     OAuth oficial PKCE + sincronização completa
lib/public-profile.js perfil público por link, sem login
lib/runner.js      executor isolado de extensão (processo filho)
lib/match.js       pontuação de casamento título/artista/duração/álbum
lib/rate-limit.js  janela de pedidos por fonte, com espera e diagnóstico
lib/resolve-cache.js cache de resolução (acerto 10min, falha 90s)
lib/zip.js         leitor ZIP mínimo
public/            interface (index.html, styles.css, app.js, device-resolver.js, profile-sync.js, sw.js)
data/              extensões instaladas (gerado, fora do Git)
```
