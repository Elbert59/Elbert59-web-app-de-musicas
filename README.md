# Web App de Músicas

Aplicativo web de música com frontend responsivo e backend Node.js.

## Objetivos do projeto

- Player com controles de reprodução, fila, volume e progresso.
- Experiência responsiva para Android e desktop.
- Integração autorizada com a conta Spotify via OAuth.
- Sincronização de informações de perfil e biblioteca conforme permissões concedidas pelas APIs.

## Arquitetura

O frontend pode ser publicado em hospedagem estática. O backend Node.js precisa de uma hospedagem que execute processos Node.js; GitHub Pages não executa o servidor.

## Segurança

- Nunca publique tokens, client secrets, arquivos .env ou credenciais.
- Configure segredos OAuth nas variáveis de ambiente do provedor de hospedagem.
- Use OAuth Authorization Code com PKCE ou fluxo adequado ao tipo de cliente.
- Solicite apenas os escopos Spotify necessários.

## Estado inicial

Este repositório foi preparado para receber os arquivos completos do aplicativo. A implementação funcional deve ser enviada a partir do pacote-fonte revisado, preservando a estrutura original.
