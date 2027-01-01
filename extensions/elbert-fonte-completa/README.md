# Elbert — Fonte Completa

Extensão Myspoti de áudio e download feita para o **Web App de Músicas do Elbert**, com código próprio (MIT). Ela substitui o conjunto de extensões de terceiros por uma fonte só, melhor e atualizada.

## O que ela faz

- **Duas fontes numa extensão só**
  - **JioSaavn** — AAC até 320 kbps, forte em repertório indiano.
  - **YouTube (normal)** — vídeo oficial, extraindo só os formatos de áudio do player, sem vídeo, forte em repertório brasileiro e ocidental.
  - A ordem segue o idioma/escrita da faixa: repertório indiano tenta o JioSaavn primeiro; o resto tenta o YouTube primeiro. Se a primeira não tiver a gravação, a outra assume — sem corrida, sem conflito.
- **Casamento rigoroso** de título (com e sem `feat.`), artista principal e convidado, álbum-base (`Believe (Deluxe Edition)` = `Believe`), duração e ISRC quando houver. Pontuação 0–100 com motivo em português.
- **Versões erradas não tocam disfarçadas**: palavras duras (cover, remix, karaokê, slowed, nightcore, lofi, instrumental...) rejeitam sempre; palavras suaves (ao vivo, acústico, demo) rejeitam no modo rigoroso e custam pontos fora dele. Remaster só perde pontos.
- **Sem prévia, nunca**: o tamanho real do arquivo é conferido antes de entregar; áudio curto demais para a faixa é rejeitado como prévia disfarçada.
- **Qualidade escolhível**: 320 / 160 / 96 kbps (96 economiza dados), respeitada nas duas fontes.
- **Cache** de acerto (10 min) e de falha (90 s), com limite de tamanho.
- **Orçamento de tempo** por resolução e **diagnóstico claro por fonte**, incluindo o melhor candidato rejeitado e o motivo.
- **Busca no idioma da faixa** (português, hindi, coreano, japonês...), com consultas alternativas: ISRC primeiro, artista + título, título + convidado, álbum-base, páginas de continuação da busca e **caminho pelo álbum oficial** (abre a lista de faixas do álbum quando a busca de músicas oscila).

## Instalação

No app: **Extensões → instalar por ZIP/link** com esta pasta (`manifest.json` + `main.js`), confirmando as permissões. No Web App de Músicas ela já vem **pré-instalada como fonte principal** a partir do pacote local do projeto; as extensões antigas ficam como reserva sequencial.

Hosts declarados (só estes): `www.jiosaavn.com`, `*.saavncdn.com`, `www.youtube.com`, `youtubei.googleapis.com`, `*.googlevideo.com`. Sem cookies, sem conta, sem senha.

## Limites honestos

- Quando um cliente do player recusa por login/bot (`LOGIN_REQUIRED`), a extensão tenta os outros clientes oficiais em paralelo (visionOS, Android VR, iOS, TV/web incorporada, web móvel) e renova a sessão de visitante uma vez. Sem login, sem cookies e sem contornar captcha: se todos recusarem, o diagnóstico curto diz isso e nada toca.
- O JioSaavn não tem a maior parte do repertório brasileiro/ocidental — por isso a segunda fonte existe.
- A qualidade máxima real é a que a fonte entrega (JioSaavn até 320 kbps; YouTube AAC ~128–160 kbps ou Opus equivalente).

## Licença

MIT — veja [LICENSE](LICENSE). Não afiliada a Spotify, YouTube, Google ou JioSaavn.
