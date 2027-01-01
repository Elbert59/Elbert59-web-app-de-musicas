## 3.8.0 — resolução pelo aparelho (endereço residencial)

O YouTube recusa o endereço da hospedagem gratuita (login/bot), mas
aceita o endereço residencial do usuário. Agora quem busca primeiro
é o **navegador do aparelho**:

- Novo `public/device-resolver.js`: a mesma lógica da extensão
  **Elbert — Fonte Completa** adaptada para rodar no cliente —
  YouTube normal (**só formatos de áudio**, sem vídeo) + JioSaavn
  (AAC até 320 kbps, endereço decifrado no aparelho), na ordem do
  idioma da faixa, com buscas em paralelo, clientes alternativos do
  player, sessão de visitante guardada no aparelho, cache de
  acerto/falha e orçamento de 12s.
- **Casamento rigoroso** igual ao da extensão: título com/sem
  feat., artista principal e convidado, álbum-base (Deluxe =
  normal), duração e ISRC; versões duras rejeitam sempre, suaves
  rejeitam no modo rigoroso; arquivo curto é rejeitado pelos bytes
  quando dá para conferir, e a trava de duração do player continua
  valendo. **Sem prévia nunca.**
- **Sem senha e sem cookies**: toda chamada do aparelho vai com
  `credentials: 'omit'` e `referrerPolicy: 'no-referrer'`. CORS é
  respeitado — onde o serviço não libera a leitura cross-origin, o
  navegador bloqueia, o motivo entra no diagnóstico e o app **cai
  para o servidor** (reserva, com as cinco fontes de lá).
- **Progresso por etapa** no player: 1/3 buscando no seu aparelho
  (YouTube/JioSaavn), 2/3 servidor de reserva, 3/3 finalizando.
  A pré-resolução da próxima música usa o mesmo caminho.
- Cache da interface `musicas-shell-v3.8.0`.

## 3.7.1 — login sempre na mesma guia

No celular, o login do YouTube abria outra guia. Correção:

- **Entrar no YouTube** e **Entrar no Spotify** deixaram de ser
  links (`<a href>`) e viraram **botões** que navegam direto com
  `location.href` na **mesma guia** — sem `target="_blank"` e sem
  `window.open` em lugar nenhum do app. O botão **Sincronizar com
  Spotify** já usava `location.href` e foi conferido.
- O service worker não intercepta mais navegação para outro site
  (login do Google/Spotify segue direto pelo navegador, na mesma
  guia); a página reserva de login do Spotify declara
  `target="_self"` explicitamente.
- Cache da interface `musicas-shell-v3.7.1`.

## 3.7.0 — login oficial do YouTube/Google

- **Tela “Entrar no YouTube”**, acessível pela tela de entrada e pela
  Biblioteca, no mesmo padrão do fluxo do Spotify: o botão abre
  `accounts.google.com/ServiceLogin` com `service=youtube` e
  `continue` para `https://www.youtube.com/`, sempre na **mesma guia**.
- Ao voltar para o app, o retorno é detectado
  (`visibilitychange`/`focus`/`pageshow`, inclusive recarregando a
  página) e a conta fica marcada como adicionada **neste aparelho**;
  retorno rápido demais mostra aviso e o botão manual “Já entrei na
  minha conta”.
- A Biblioteca mostra o estado da conta do YouTube, com **Desfazer**
  para apagar só a marca local (não sai da conta do Google).
- **Sem senha no app e sem capturar cookies**: a senha só é digitada
  na página oficial do Google. O login fica no navegador e **não
  transfere a sessão para o servidor**, portanto, sozinho, não
  garante que o YouTube libere o áudio para a hospedagem.
- Cache da interface `musicas-shell-v3.7.0`.

## 3.6.2 — cinco fontes garantidas e clientes alternativos do YouTube

No Render, o YouTube normal recusou com `LOGIN_REQUIRED` ("confirme
que não é robô") e as reservas Melzo apareciam "não instalada ou
desativada". Correções:

- **Cinco fontes sempre instaladas e ativas**: a migração reativa
  as cinco a cada subida (antes só uma vez; desativação/removal
  antiga sobrevivia), instalação das reservas em paralelo (antes
  sequencial, somando prazos do GitHub), nova tentativa automática
  em 30s se a rede falhar, e nem `PREINSTALL_EXTENSIONS=0` nem
  remoção antiga bloqueiam as cinco. O orçamento da reprodução
  agora conta depois do bootstrap.
- **Elbert — Fonte Completa 1.0.2**: quando um cliente do player
  do YouTube recusa por login/bot, tenta os outros clientes
  oficiais em paralelo (visionOS, Android VR, iOS, TV/web
  incorporada, web móvel — o último sem sessão) e renova a sessão
  de visitante uma vez. Sem login, sem cookies, sem contornar
  captcha. Diagnóstico curto, sem o texto longo em inglês.
- Cache da interface `musicas-shell-v3.6.2`.

## 3.6.1 — velocidade (<20s) e YouTube normal na extensão própria

“APT.” (ROSÉ) levou 86s buscando no Render. Causas: pedidos
sequenciais com prazo de 15s + retry no executor (até 31s num
pedido só), orçamento total de 200s, principal com teto de 80s e
variantes sequenciais em cada reserva. Correções:

- **Meta: resolver ou errar em menos de 20s.** Orçamento total
  200s → **16s**; fonte principal com teto curto de **12s** e uma
  tentativa só; reservas só entram se a principal falhar rápido
  (≤9s), cada uma com uma tentativa curta (3–5s) no que sobrou.
  Cliente aborta em 22s e mostra **progresso por etapa**
  (principal → reservas → finalizando) com contador.
- **Executor**: prazo curto por pedido (`timeoutMs`, padrão 8s),
  conexão 3s, **sem retry**; `myspoti.http.all` agora é paralelo de
  verdade (um curl `--parallel`), não sequencial disfarçado.
- **Elbert — Fonte Completa 1.0.1**: duas buscas em paralelo,
  teto de 7,5s na primeira fonte interna, orçamento de 11s, menos
  tentativas (1 continuação, 2 players), sessão de visitante em
  cache entre resoluções e **YouTube normal no lugar do YouTube
  Music** — busca em `www.youtube.com`, casamento rigoroso com
  canal oficial/Topic/VEVO e extração **só dos formatos de áudio**
  do player, sem vídeo. Host `music.youtube.com` removido do
  manifest. Pacote local sincronizado e atualizado no lugar no
  servidor quando a versão muda.
- Diagnóstico agora traz o tempo de cada fonte (`ms`) e o total
  (`elapsedMs`). Cache da interface `musicas-shell-v3.6.1`.

Teste local (servidor real): neste ambiente o YouTube recusa o IP
(403 lento), então as ocidentais erram rápido e honestas — APT.
15,6s, Cedo Ou Tarde 14,8s, Beauty and a Beat 15,0s, POP! 14,4s,
In the End 14,1s — e “Tum Hi Ho” tocou inteira em 7,3s pela
principal. Fixture do YouTube normal: vídeo ignorado, só AAC
entregue, slowed rejeitado. No Render, onde a busca já respondeu,
a principal deve resolver dentro do teto.

## 3.6.0 — extensão própria: Elbert — Fonte Completa

A pedido do dono, nasceu uma extensão Myspoti nova, muito melhor e
atualizada, com código próprio (MIT) em
`extensions/elbert-fonte-completa/` (`manifest.json`, `main.js`,
`README.md`, `LICENSE`) — sem copiar código das Melzo:

- **Duas fontes numa extensão só**: **JioSaavn** (AAC até 320 kbps,
  forte em repertório indiano) e **YouTube Music** (gravação oficial,
  forte em brasileiro/ocidental), na ordem do idioma/escrita da
  faixa. Sessão de visitante renovada quando o player recusa,
  páginas de continuação da busca e **caminho pelo álbum oficial**
  (abre a lista de faixas do álbum quando a busca oscila).
- **Casamento rigoroso** título (com/sem feat.), artista principal e
  convidado, álbum-base, duração e ISRC; versões duras rejeitam
  sempre, suaves rejeitam no modo rigoroso, remaster só perde
  pontos. Tamanho real do arquivo conferido antes de entregar:
  prévia disfarçada não toca.
- **Qualidade escolhível** 320/160/96 nas duas fontes, **cache** de
  acerto (10 min) e falha (90 s), **orçamento de tempo** e
  **diagnóstico claro por fonte interna**, com melhor candidato
  rejeitado e motivo. Ganchos `audio-source`, `download-source`
  (prefere AAC/.m4a) e `status`.
- **Integração**: pré-instalada como **fonte principal** a partir do
  pacote local do projeto (sem rede, sobrevive a disco temporário);
  Melzo — JioSaavn, Melzo — Spotify Pro, Melzo Upgrade e YouTube
  Music Download Helper continuam como reserva sequencial.
  Migração 3.6.0 reativa as cinco nas prioridades 1–5. Loja mostra a
  extensão própria e reinstala do pacote local com confirmação.
  Orçamento total 200s; teto da fonte principal 80s.
- Cache da interface atualizado para `musicas-shell-v3.6.0`.

Teste real local (disco limpo, 5/5 pré-instalaram, health 3.6.0):
**as cinco músicas resolveram inteiras pela Elbert — Fonte
Completa** — “Cedo Ou Tarde” (NX Zero, 11,9s), “Beauty and a Beat”
(Justin Bieber, 1,8s), “POP!” (NAYEON, 1,9s), “Tum Hi Ho” (Arijit
Singh, 2,1s) e “In the End” (Linkin Park, 1,8s). Isolada, com
idioma hindi, “Tum Hi Ho” veio do JioSaavn em AAC 320; download em
qualidade pequena entregou .m4a. Limite honesto: validado
localmente, não no Render/celular — hospedagem com IP de datacenter
pode ser recusada pelo YouTube Music; nesse caso as reservas
assumem e o diagnóstico diz o motivo.

## 3.5.1 — feat./convidado, Deluxe, prazos e melhor candidato

No Render, a busca do YouTube Music respondia mas não casava
“Beauty and a Beat (feat. Nicki Minaj)” (Justin Bieber, *Believe
(Deluxe Edition)*), e JioSaavn/Spotify Pro estouravam o tempo:

- **Casamento com participação nos dois lados**: título sem feat.
  casa com título com feat. e vice-versa; convidado creditado como
  principal (“Justin Bieber & Nicki Minaj”), no título ou ausente
  não rejeita — convidado ausente custa quase nada, convidado
  diferente custa mais. Álbum compara na forma base: *Believe
  (Deluxe Edition)* = *Believe (Deluxe)* = *Believe*.
- **Tentativas com as variantes nas quatro fontes**: título sem
  feat. + artista principal + álbum-base primeiro; depois título
  com feat. + principal e convidado + álbum original; depois sem
  feat. + principal e convidado. Antes, Upgrade e Helper recebiam
  uma chamada só, justamente na forma que o casamento interno
  delas rejeitava.
- **Prazos maiores por fonte, primeira tentativa curta**: tetos
  JioSaavn 24s, Spotify Pro 40s, Melzo Upgrade 32s e Helper 44s
  (orçamento total 140s), mas a primeira tentativa de cada fonte é
  curta (8s/12s/10s/14s) — fonte lenta é abandonada rápido e sobra
  tempo para as outras; o teto maior só é gasto com resposta rápida
  sem achar, nas variantes.
- **Diagnóstico com o melhor candidato rejeitado**: quando a fonte
  informa candidatos ou devolve áudio rejeitado pelo casamento/
  bytes, a tela mostra o candidato mais perto, a pontuação e o
  motivo, em vez de só “não achou”.
- Cache da interface atualizado para `musicas-shell-v3.5.1`.

Testes locais de casamento: “Beauty and a Beat” casou (98–100/100)
com candidato sem feat., com feat., com convidado como principal e
com álbum *Believe*/*Believe (Deluxe)*; versão ao vivo continuou
rejeitada no modo rigoroso.

## 3.5.0 — quatro fontes: JioSaavn, Spotify Pro, Upgrade e Helper

A pedido do dono, **YouTube Music Download Helper** e **Melzo
Upgrade** foram instaladas junto da **Melzo — JioSaavn** e da
**Melzo — Spotify Pro**:

- **Quatro únicas fontes ativas/pré-instaladas**, nesta ordem:
  JioSaavn, Spotify Pro, Melzo Upgrade e YouTube Music Download
  Helper. Sem SoundCloud e sem reserva; as outras continuam na loja
  para instalação manual, mas não entram na resolução.
- **Migração 3.5.0 (uma vez)**: remove do servidor qualquer extensão
  que não seja uma das quatro, reativa as presentes com prioridades
  1–4 e limpa remoção antiga das quatro — Helper e Upgrade são
  instaladas sozinhas na hospedagem. Instalação manual posterior não
  é apagada nos reinícios seguintes.
- **Resolução sequencial, sem conflito**: teto por fonte dentro do
  orçamento total de 105s — JioSaavn 18s, Spotify Pro 30s, Melzo
  Upgrade 16s e Helper 32s. Variante de título/artista só nas duas
  primeiras e só após resposta rápida sem achar; tempo esgotado ou
  limite de pedidos passa direto para a próxima fonte.
- **Helper pelo download-source**: ela só fornece esse gancho, então
  o app normaliza a lista de arquivos dela e usa o arquivo completo
  para tocar, com a mesma validação de casamento e bytes. O teste da
  loja também aceita esse retorno.
- **Diagnóstico curto por fonte** (no máximo as quatro), casamento
  rigoroso, validação de bytes e **sem prévia** mantidos.
- Cache da interface atualizado para `musicas-shell-v3.5.0`.

Teste real local (cada fonte separada, seis músicas): só a JioSaavn
resolveu, “Tum Hi Ho” inteira em 5,2s (AAC, ~10 MB). Nas outras
cinco, a busca JioSaavn respondeu HTTP 200 sem ter a gravação. As
três fontes de YouTube Music não resolveram nenhuma neste ambiente:
`music.youtube.com` respondeu HTTP 403/sem resposta e várias
chamadas estouraram o teto — bloqueio de IP de datacenter, não
conflito entre extensões. Na resolução integrada, “Cedo Ou Tarde”
passou pelas quatro em 60,5s com diagnóstico curto de cada uma e
nada tocou.

## 3.4.0 — Melzo — Spotify Pro de volta, junto da JioSaavn

A análise da 3.3.0 provou que o limite era catálogo: o JioSaavn não
tem a maior parte do repertório brasileiro/ocidental. O dono
autorizou voltar a segunda fonte:

- **Duas únicas fontes ativas/pré-instaladas**: **Melzo — JioSaavn**
  (prioridade 1) e **Melzo — Spotify Pro** (prioridade 2, YouTube
  Music). Sem SoundCloud e sem as demais na resolução; a loja
  continua com as outras para instalação manual, mas instalar outra
  não muda as fontes.
- **Migração 3.4.0 (uma vez)**: remove do servidor qualquer extensão
  instalada que não seja uma das duas (inclusive resquícios no disco
  da hospedagem), reativa as duas presentes e limpa remoção antiga
  das duas — a Spotify Pro, apagada pela fonte única da 3.2.0, é
  **reinstalada sozinha no Render** na primeira subida.
- **Resolução sequencial, sem conflito**: JioSaavn primeiro (rápida),
  com teto próprio de 22s para nunca roubar o tempo da segunda; se
  não achar, Spotify Pro com prazo generoso (28s, variante 18s).
  Orçamento total de 70s. Variante de título/artista só após
  resposta rápida sem achar; tempo esgotado ou limite de pedidos
  passa direto para a próxima fonte.
- **Diagnóstico curto por fonte** (no máximo as duas), casamento
  rigoroso, validação de bytes e **sem prévia** mantidos.
- **Executor corrigido**: a API Myspoti é `http.post(url, body, opts)`
  e o executor tratava o corpo como opções — o POST ia vazio e o
  YouTube Music respondia HTTP 411, então a Spotify Pro nunca achava
  nada por aqui. Agora o corpo e os cabeçalhos vão de verdade.
- Cache da interface atualizado para `musicas-shell-v3.4.0`.

## 3.3.0 — análise completa de conexão

Diagnóstico de ponta a ponta (executor, API JioSaavn, casamento,
cache, orçamento): a conexão está saudável — a busca responde
HTTP 200 em ~1s — e o limite real é de catálogo: o JioSaavn é
forte em repertório indiano e fraco em brasileiro/ocidental, então
músicas como Cedo Ou Tarde não existem lá e o casamento rigoroso
rejeita corretamente os candidatos errados.

- Executor: prazo de conexão separado (6s), compressão, uma nova
  tentativa só em falha transitória de rede e um único User-Agent
  (o da extensão quando ela define).
- Busca com variantes de artista (principal sozinho, sem feat./&)
  além das variantes de título, até 3 tentativas dentro do orçamento.
- Diagnóstico honesto: distingue "busca respondeu, catálogo não tem
  esta gravação" de bloqueio, limite e tempo esgotado.
- Cache de falha de 90s para 30s: tentar de novo volta a buscar logo.
- Fonte única Melzo — JioSaavn mantida, sem SoundCloud, sem prévia.
- Cache da interface atualizado para `musicas-shell-v3.3.0`.

## 3.2.1 — reserva interna removida: só Melzo — JioSaavn

A pedido do dono, depois de uma música abrir pela reserva com só
9 segundos:

- **Reserva interna removida por completo da resolução** (módulo,
  rota de stream e variáveis de ambiente apagados). Fonte única de
  verdade: só a **Melzo — JioSaavn** resolve o áudio; se ela não
  achar a música inteira, o erro aparece e nada toca — sem fallback.
- **Player e erro sem citar a reserva**: textos atualizados e
  **diagnóstico só da JioSaavn**, uma frase clara. Exclusões de
  outras fontes vindas de clientes antigos são ignoradas (não entram
  na resolução nem no diagnóstico); áudio curto no aparelho descarta
  só o candidato e tenta de novo na JioSaavn.
- A **loja continua igual** (17 extensões para instalação manual),
  mas instalar outra não muda a fonte de reprodução.
- Cache da interface atualizado para `musicas-shell-v3.2.1`.

## 3.2.0 — fonte única: só Melzo — JioSaavn

A pedido do dono, depois de uma resolução em que várias fontes deram
tempo esgotado e o orçamento acabou antes da reserva:

- **Só a Melzo — JioSaavn é pré-instalada e ativa.** Na primeira
  subida desta versão, uma migração única **remove do servidor** as
  outras extensões instaladas (inclusive as pré-instaladas pelas
  versões anteriores que ainda estiverem no disco da hospedagem) e
  reativa a JioSaavn como prioridade 1. As outras **continuam na
  loja** para instalação manual, mas não entram na resolução de
  áudio mesmo se instaladas.
- **Resolução sem corrida nem ondas longas**: no máximo duas
  tentativas da JioSaavn (título limpo; título sem pontuação só se
  ela responder rápido sem achar — tempo esgotado ou limite de
  pedidos vai direto para a reserva). Orçamento total de 40s com
  12s guardados para a **reserva interna**, que continua como
  último recurso e não fica mais sem tempo.
- **Diagnóstico curto**: no máximo a JioSaavn e a reserva, uma
  frase clara por fonte, sem despejar host/status de cada pedido.
- Cache da interface atualizado para `musicas-shell-v3.2.0`.

## 3.1.2 — qualidade escolhível, modo rigoroso e cache de resolução

Aprendizados do estudo da extensão Melzo — JioSaavn, aplicados com
implementação própria (sem reutilizar código dela):

- **Qualidade 320/160/96 kbps escolhível** na Biblioteca ("Qualidade
  e casamento"): o pedido vai às extensões (`myspoti.settings`
  agora entrega `quality`/`strict` de verdade no executor) e à
  reserva SoundCloud, que escolhe a maior qualidade que não passa
  do pedido. **Economia de dados força 96 kbps** sem apagar a
  escolha guardada.
- **Modo rigoroso ligável/desligável** (ligado por padrão): só a
  gravação oficial. Palavras **duras** de outra gravação (cover,
  remix, karaokê, slowed, nightcore, lofi, instrumental...) rejeitam
  sempre, nos dois sentidos; palavras **suaves** (ao vivo, acústico,
  unplugged, demo, reprise, radio edit) rejeitam no rigoroso e, fora
  dele, custam 15 pontos — com limiares de título/artista/duração
  mais soltos para aceitar o casamento próximo.
- **Cache de resolução com limite** (`lib/resolve-cache.js`): acerto
  vale **10 minutos**, falha vale **90 segundos**, no máximo 64
  entradas (configurável por `RESOLVE_CACHE_MAX`). Chave inclui
  qualidade e modo; tentativa com exclusões nunca usa o cache.
- **Orçamento de tempo por resolução** (45s padrão,
  `RESOLVE_BUDGET_MS`): ondas param quando o orçamento acaba, com
  diagnóstico claro. A **primeira requisição ganha prazo maior**
  (20s, `FIRST_REQUEST_TIMEOUT_MS`) para rede móvel lenta; as
  seguintes, 12s (`NEXT_REQUEST_TIMEOUT_MS`).
- Cache da interface atualizado para `musicas-shell-v3.1.2`.

## 3.1.1 — casamento de candidato e limite de pedidos

- **Pontuação de casamento em todas as fontes** (`lib/match.js`,
  implementação própria): título, artista, duração e álbum pontuam
  separados; candidato de **outra versão** (ao vivo/live, cover,
  remix, acústico, karaokê, slowed, nightcore etc.) é rejeitado
  quando a faixa original não tem essa palavra; **remaster só perde
  pontos**, não é rejeitado. Vale para a reserva SoundCloud e para
  qualquer extensão que informe título/artista/álbum/duração/ISRC do
  candidato — e, numa onda, vence o melhor casamento, não o primeiro.
- **ISRC primeiro**: quando o catálogo informa o ISRC (Deezer/Spotify),
  ele abre o plano de busca, vai no payload para as extensões e, na
  reserva, ISRC igual confirma a gravação e ISRC diferente rejeita.
- **Idioma da faixa com reserva em inglês**: o plano de busca detecta
  o idioma provável (alfabeto/palavras; português ganha consultas
  "completa/oficial") e ordena as consultas nesse idioma antes do
  inglês.
- **Limite de pedidos com espera e diagnóstico claro**
  (`lib/rate-limit.js`): janela por fonte no servidor e na reserva,
  buscas da reserva em lotes pequenos parando cedo com candidato
  forte, HTTP 429 respeita o `Retry-After` (espera curta e tenta de
  novo; espera longa vira "aguarde Xs" no diagnóstico, nunca um falso
  "não encontrou"). O executor agora espera de verdade quando a
  extensão pede (`util.sleep`), entende o outcome `rate-limited` e
  devolve os cabeçalhos da resposta (sem cookie) à extensão.
- Cache da interface atualizado para `musicas-shell-v3.1.1`.

## 3.1.0 — loja de extensões completa, por categoria e com busca

- **17 extensões na loja**, organizadas em **Áudio** (13), **Letra**,
  **Descoberta** e **Experiência**, com busca por nome, categoria ou
  função. Novas: Ima-Flow, Qbz API, Scadify SoundCloud, Eclipse FLAC
  Bridge, YouTube Music Download Helper, Myspoti Lite, Romanizer,
  Fresh Home, DJ Mode e Never Play (Stream Bridge e NullBeat já
  estavam).
- **Pré-instalação ampliada para 8 fontes de áudio**: Aster, Ima-Flow,
  Qbz API, SoundCloud, Scadify SoundCloud, Melzo — Spotify Pro,
  Melzo Upgrade e Melzo — JioSaavn voltam sozinhas a cada
  deploy/reinício. As demais ficam na loja para instalar com um toque,
  sempre com confirmação de permissões antes de executar código.
- Cache da interface atualizado para `musicas-shell-v3.1.0`.

## 3.0.4 — áudio curto exclui a fonte e tenta outra sozinho

- **Fluxo completo no aparelho**: se uma fonte devolver áudio curto
  (ex.: “Cedo Ou Tarde” com só 10s de 193s), o player não para mais
  no erro — exclui aquela fonte/candidato e pede outra resolução
  automaticamente, repetindo até achar um completo validado ou
  esgotar as fontes. Erro final só depois de esgotar tudo, com
  diagnóstico por fonte acumulado das tentativas.
- **Servidor aceita lista de exclusões** (`exclusions: { extensions,
  candidates }`) e mantém **cache de candidatos curtos rejeitados
  por faixa**: candidato que já devolveu prévia disfarçada nunca é
  repetido para a mesma música, nem na reserva SoundCloud.
- **Repertório nacional priorizado**: faixas brasileiras (acentos,
  palavras em português, artistas nacionais) tentam Aster/SoundCloud
  primeiro, com consultas “completa/oficial”, e o JioSaavn por último.

## 3.0.3 — busca de áudio completo mais insistente

- **Aster/SoundCloud primeiro**: a resolução agora tenta em ondas —
  Aster (NetEase/Qobuz) e SoundCloud antes das fontes que bloqueiam
  datacenter, depois todas, depois consultas alternativas de título
  (original e sem pontuação, com álbum).
- **Validação de bytes também nas extensões**: áudio curto devolvido
  por qualquer fonte é rejeitado pelo tamanho real e a busca segue
  para a próxima fonte — prévia disfarçada nunca toca.
- **Reserva SoundCloud com mais candidatos**: consultas alternativas
  (artista+título, título+artista, sem pontuação, com álbum),
  segunda página das consultas principais e até 25 candidatos
  validados por duração/bytes até achar um completo.

## 3.0.2 — bytes reais, cache novo na hora e player escuro opaco

- **Reserva SoundCloud valida os bytes reais dos segmentos**:
  além da soma dos `#EXTINF` (que pode mentir: dizer 2:48 com
  segmentos de ~9s, caso “POP!” no celular), o servidor soma o
  tamanho real de todos os segmentos HLS e estima a duração pelo
  bitrate do preset; stream curto de verdade é rejeitado com o
  motivo em KB/segundos, tenta o próximo candidato e, sem
  candidato completo, erro claro sem tocar nada.
- **Cache-busting forte**: assets com `?v=3.0.2` na URL, HTML e
  service worker com `no-cache, no-store`, service worker novo
  (rede primeiro, apaga todos os caches antigos, `skipWaiting` +
  `clients.claim`, registro com `updateViaCache:'none'` e recarga
  única ao trocar o controlador) — interface velha não fica presa
  no celular depois de atualizar.
- **Player opaco mesmo com capa clara**: cor da capa com teto de
  luminância e gradiente escurecido para preto; nada de trás
  aparece nem o topo fica claro.

## 3.0.1 — sem áudio curto disfarçado e player opaco

- **Reserva SoundCloud valida a duração real**: soma os `#EXTINF`
  da playlist HLS (e confere o tamanho do arquivo progressive)
  antes de aceitar; stream com menos de 80% da faixa — ou menos
  de 60s para faixa longa, como os ~9s de “POP!” — é rejeitado,
  tenta o próximo candidato e, sem candidato completo, mostra
  erro claro sem tocar nada. Trava igual no player do aparelho
  (`loadedmetadata`) para qualquer fonte.
- **Player expandido opaco**: gradiente da capa para preto sem
  transparência no meio; a busca atrás não vaza mais.

## 3.0.0 — player redesenhado no estilo Spotify atual

- **Fundo**: gradiente da cor dominante da capa escurecendo para
  preto; a mesma cor tinge o cartão de letra e o miniplayer.
- **Capa e cabeçalho**: capa grande quadrada com cantos arredondados
  e sombra; topo com seta de minimizar, “Tocando agora” + fonte e
  menu de mais opções; título negrito e artista cinza à esquerda,
  coração à direita (verde preenchido quando curtida).
- **Progresso e controles**: barra fina branca preenchida com
  bolinha e tempos (atual/restante); aleatório/repetir menores em
  cinza (verdes com ponto quando ativos), anterior/próxima médios e
  play/pausa em círculo branco grande — ícones SVG desenhados no app,
  sem emoji nem logo oficial.
- **Ícones inferiores**: letra, compartilhar (compartilhamento
  nativo do aparelho ou copiar link) e fila; cartão de letra
  colorido com a cor da capa e linha atual em branco.
- **Miniplayer**: flutuante, arredondado, tingido pela capa, com
  progresso fino branco na base.
- Adicionar/baixar, temporizador de sono e velocidade ficam no menu
  de mais opções (…). Mantidos: sem prévia nunca, extensões como
  fonte do áudio completo, gestos, fila com reordenar e diagnóstico
  de erro por fonte.
- Cache da interface atualizado para `musicas-shell-v3.0.0`.

## 2.9.0 — diagnóstico real, 5 extensões e reserva SoundCloud

- **Cinco pré-instaladas**: além de Melzo — Spotify Pro, Melzo Upgrade
  e Melzo — JioSaavn, agora **Aster** (NetEase/Qobuz) e **SoundCloud**
  também são pré-instaladas. Numa atualização sobre a instalação
  antiga de 3, as duas novas entram sozinhas; remoção manual continua
  respeitada. Fontes diferentes porque YouTube Music/JioSaavn podem
  bloquear IP de datacenter (Render).
- **Executor completo**: a superfície Myspoti ganhou `on`, `settings`,
  `storage` (get/set/remove), `query`, `http.all`, `work`, `page`,
  `notify`, `debug`, `locale`, `features` e `extension`. Sem isso,
  Aster e SoundCloud quebravam na carga
  (`myspoti.on is not a function`) e nunca resolviam — era um dos
  motivos reais de “não encontrou” para tudo.
- **Diagnóstico detalhado**: o executor registra cada pedido de rede
  da extensão (host, status HTTP, erro de conexão e sinais de
  captcha/login/região/limite). Quando uma música não resolve, a tela
  mostra o motivo real por fonte — ex.: `music.youtube.com HTTP 403`
  — em vez de só “não encontrou”. Sem despejar corpo de resposta.
- **Reserva interna SoundCloud público**: se todas as extensões
  falharem, o servidor busca no SoundCloud público e toca o áudio
  completo dentro do player do app, sem abrir site externo. Prévia
  de 30s (`SNIP`/`snipped`), remix/versão alterada e duração que não
  casa são rejeitados; stream criptografado (DRM) não é contornado e
  vira motivo no diagnóstico. HLS aberto é remontado pelo servidor
  para tocar no Android; o link de remontagem é assinado e expira.
- Cache da interface atualizado para `musicas-shell-v2.9.0`.

## 2.8.0 — sincronização completa: oficial + link público + reserva

- **Oficial**: botão **Sincronizar com Spotify** com OAuth PKCE na
  mesma guia quando configurado, retorno já sincronizado e
  sincronização automática ao abrir a Biblioteca se já autorizado
  (no máximo uma vez por minuto). `/configurar-sincronizacao` guia a
  configuração única em 3 passos e detecta se já está configurado.
- **Link público**: campo na Biblioteca para colar
  `open.spotify.com/user/<id>`; o servidor busca nome, foto e
  playlists públicas via oEmbed/página pública, sem login, importa
  sem duplicar e mostra erro legível se o perfil for
  privado/inexistente. Nova rota `POST /api/profile/public` e módulo
  `lib/public-profile.js` (só hosts oficiais do Spotify).
- **Reserva**: a última sincronização fica persistida no aparelho com
  data, origem (oficial/link público/link) e contadores, restaurada
  automaticamente se o perfil ativo sumir e nunca apagada por
  reinício da hospedagem; botão **Restaurar reserva** na Biblioteca.
- Biblioteca mostra os três caminhos com o estado de cada um; cartão
  de perfil indica data e origem da sincronização.
- Cache da interface atualizado para `musicas-shell-v2.8.0`.

## 2.7.0 — extensões principais pré-instaladas

- Corrige o app público sem extensões após deploy/reinício em
  hospedagem com disco temporário: se `data/extensions` estiver vazio,
  o servidor pré-instala automaticamente, em segundo plano e com log
  claro, **Melzo — Spotify Pro**, **Melzo Upgrade** e
  **Melzo — JioSaavn** a partir dos repositórios já catalogados.
- Se a rede falhar, o app não trava: o estado fica no diagnóstico da
  loja e abrir a loja de novo tenta completar as que faltam. A primeira
  reprodução também aguarda a pré-instalação em andamento.
- Loja mostra aviso de pré-instalação, estado de cada extensão
  principal, ganchos/hosts das instaladas e botão **Testar** rápido
  (status quando houver; senão resolve uma música conhecida).
- Pré-instaladas podem ser desativadas/removidas; instalações manuais
  futuras continuam exigindo confirmação de permissões antes de rodar.
  `PREINSTALL_EXTENSIONS=0` desliga o comportamento.
- Cache da interface atualizado para `musicas-shell-v2.7.0`.

## 2.6.1 — correção do link de perfil compactado

- Corrigido o erro **“Failed to fetch”** ao abrir link
  `#perfil=gz.…` no navegador: a descompressão não usa mais
  `fetch`, `Blob.stream()` nem `new Response(stream)`; agora lê o
  `DecompressionStream('gzip')` manualmente a partir dos bytes
  base64url, com reserva para link sem gzip e erro legível em
  português se o link estiver cortado ou inválido.
- Cache da interface atualizado para `musicas-shell-v2.6.1`.

## 2.6.0 — sincronização sem trabalho de JSON

- **Link de perfil automático**: abrir o app com
  `#perfil=<base64url do JSON {displayName, items}>` ou
  `#perfil=gz.<base64url gzip>` importa sozinho sem duplicar, mostra
  “Sincronizado ✓” com contadores e limpa o hash da URL.
- **Botão principal Sincronizar com Spotify** na Biblioteca: usa a
  autorização oficial na mesma guia quando configurado e volta já
  sincronizado; sem configuração, aponta para a página de
  configuração única.
- **Página `/configurar-sincronizacao`**: explica em 3 passos a
  configuração única do dono para sincronização automática de verdade,
  com o Redirect URI exato do endereço atual.
- Painel JSON manual vira apenas reserva recolhida em
  **Opções avançadas**, fora da vista principal.
- Cache da interface atualizado para `musicas-shell-v2.6.0`.

## 2.5.0 — conta rápida na mesma guia

- Tela rápida de adicionar conta dentro do próprio app, estilo
  Spotify: nome e e-mail (nunca senha), **Adicionar conta e entrar**
  cria o perfil local, sincroniza a biblioteca do aparelho e passa
  direto para o app; Biblioteca mostra a conta com **Sincronizar** e
  **Sair**.
- **Entrar no Spotify** na mesma guia, sem nova aba: com
  `SPOTIFY_CLIENT_ID` configurado, fluxo oficial de autorização e
  retorno automático já com perfil sincronizado; sem configuração,
  mesma guia para a página oficial de login e liberação automática
  ao voltar.
- Frase de segurança na tela: a senha do Spotify nunca é pedida
  dentro do app.
- Cache da interface atualizado para `musicas-shell-v2.5.0`.

## 2.4.0 — sincronização do perfil na Biblioteca

- Botão **Sincronizar dados do Spotify** na Biblioteca abre painel claro
  com três caminhos, sem Client ID na tela principal: importar o
  arquivo JSON do perfil, colar da área de transferência com um toque
  ou colar manualmente.
- Validação do formato
  `{displayName, items:[{kind, spotifyId, title, subtitle, url}]}` com
  erro legível em português quando algo está errado; importação mescla
  sem duplicar e mostra contadores e data/hora da sincronização.
- O painel explica em uma frase que a página de login sozinha não
  libera a leitura dos dados, por segurança do Spotify, por isso a
  sincronização usa o arquivo de perfil.
- Cache da interface atualizado para `musicas-shell-v2.4.0`.

## 2.3.0 — login libera ao voltar, sem clique extra

- Sem Client ID: **Entrar no Spotify** abre a página oficial em nova
  aba e arma a espera; ao voltar para a aba do app
  (`visibilitychange`/`focus`/`pageshow`), mostra brevemente
  “Verificando seu login…” e libera automaticamente para a Biblioteca,
  gravando a confirmação no aparelho.
- Retorno em menos de 3 segundos mostra aviso gentil para tentar de
  novo e revela **Já entrei na minha conta** apenas como reserva
  discreta. Continuar sem conta e Desfazer mantidos.
- A tela explica em uma frase que, por segurança, o Spotify não deixa
  o app ler a sessão, por isso a liberação acontece ao voltar.
- Cache da interface atualizado para entregar a nova lógica.

## 2.2.0 — login simples, só página oficial

- Nada de Client ID nem configuração: **Entrar no Spotify** abre apenas
  a página oficial de login em nova aba; a senha fica só no Spotify.
- **Já entrei na minha conta** grava a confirmação no aparelho, libera
  e passa para a Biblioteca; Continuar sem conta e Desfazer na
  Biblioteca. Conta confirmada aparece no cartão de perfil e os dados
  do perfil entram colando o JSON, sem promessa de leitura automática
  sem autorização.
- Removidos da interface pedidos/avisos de configuração; sincronização
  do servidor vira caminho opcional invisível.

## 2.1.0 — página de login do Spotify

- Tela de entrada estilo Spotify: primeiro o login oficial, em seguida
  perfil, playlists, artistas seguidos, álbuns e curtidas entram na
  Biblioteca sem duplicar; Continuar sem conta, Sincronizar de novo e Sair.
- Servidor: OAuth Authorization Code com PKCE (sem client secret),
  `SPOTIFY_CLIENT_ID`/`SPOTIFY_REDIRECT_URI` do ambiente, sessão em
  cookie httpOnly assinado, tokens só na memória do servidor.
- Sem configuração, a tela mostra o passo que falta com link oficial e
  mantém a importação por JSON como reserva.

## 2.0.0 — igual ao app do Muse

- Interface reconstruída no padrão do app: início limpo com saudação, grade de atalhos e carrosséis; busca com autopreenchimento, você quis dizer, recentes, em alta, resultado principal, filtros, ordenação e Mostrar mais; página do artista e do álbum; player em tela cheia com gradiente da capa, fila, temporizador, velocidade e gestos; miniplayer flutuante; biblioteca com perfil e economia de dados.
- Servidor: /api/search completo (músicas/álbuns/artistas/playlists/correção), /api/trending, /api/artist, /api/album, /api/lyrics. Sem prévia nunca.

# Changelog

## 1.1.0 — pronto para publicar
- Deploy em um clique: `render.yaml` (Render Blueprint, plano free,
  health check em `/api/health`), `Procfile`, `railway.json` e
  `nixpacks.toml` (Railway, com `curl` para o executor de extensões).
- CI no GitHub Actions: `node --check` em todos os JS e teste de
  fumaça subindo o servidor (`/api/health`, `/api/search`, home).
- Servidor escuta em `0.0.0.0` na `PORT` do ambiente.
- Cabeçalhos de segurança (CSP, nosniff, frame, referrer, permissions).
- Página 404 amigável em português.
- `/api/health` informa a versão.

## 1.0.0 — primeira versão
- Interface escura estilo Spotify responsiva (Início/Buscar/Biblioteca/Extensões).
- Busca de catálogo Deezer + Apple Music com autopreenchimento.
- Player completo: fila, aleatório, repetir, progresso, volume,
  teclado e Media Session.
- Extensões Myspoti: loja de recomendadas, instalação por link/ZIP com
  confirmação de permissões, execução isolada no servidor só nos hosts
  declarados, resolução de áudio completo em corrida paralela, sem prévia.
- Biblioteca/perfil no navegador e offline básico (service worker).
