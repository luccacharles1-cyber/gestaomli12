# Aplicativos iPhone e Android (Capacitor)

O Gestão roda em três lugares com o mesmo servidor, login e banco: navegador (site publicado), app iPhone e app
Android. Os apps levam as telas do próprio Gestão empacotadas (sem `server.url`, que o Capacitor diz não ser para
produção) e chamam as server functions do site publicado.

## Como funciona

- `MOBILE_BUILD=1` (script `scripts/mobile/build-web.ts`) gera as telas em modo SPA em `mobile/www`, sem Nitro.
- As server functions vão para `VITE_PUBLIC_APP_URL` (`src/lib/native-app.ts` → `createStart({ serverFns.fetch })`).
  O servidor aceita só as origens dos apps (`capacitor://localhost`, `https://localhost`) e só em `/_serverFn/`
  (`src/lib/app-origins.ts`): CSRF e CORS sem cookies; a autenticação continua sendo o token do Supabase.
- Sessão: Keychain (iPhone) / Keystore (Android) via `@aparajita/capacitor-secure-storage`; no navegador continua o
  `localStorage`. Sair remove primeiro o aparelho das notificações (`sign-out-device.ts`).
- Login com Google fica escondido no app (exigiria "Entrar com Apple" na App Store, diretriz 4.8).
- Links externos, WhatsApp e downloads (recibos/PDF) abrem pelo sistema (navegador interno ou compartilhar).
- Sem internet: aviso fixo "Nada pode ser salvo até a conexão voltar". Não há venda offline.
- Botão voltar do Android: fecha diálogo, volta a tela ou minimiza.
- Notificações de venda: o mesmo `push_outbox` (0071) envia para Web Push, APNs e FCM (0072,
  `src/lib/native-push.server.ts`). A permissão só é pedida ao tocar em "Ativar neste celular".

## Comandos

```bash
# Teste local (emulador/simulador falando com o servidor deste computador — nunca para as lojas)
DEV_HOST=127.0.0.1 bun run dev
bun run mobile:local:android      # depois: adb reverse tcp:8080 tcp:8080 e instalar
bun run mobile:local:ios          # depois: abrir ios/App/App.xcodeproj no Xcode

# Build para as lojas (usa o site publicado)
VITE_PUBLIC_APP_URL=https://<site publicado> bun run mobile:sync
bun run mobile:ios / bun run mobile:android   # abre Xcode / Android Studio
```

Ícones e tela de abertura: `bun scripts/mobile/make-assets.ts && npx capacitor-assets generate --ios --android`.

## Variáveis de ambiente (servidor/Netlify, nunca no app)

`VITE_PUBLIC_APP_URL`, `VAPID_*`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_TOPIC`, `APNS_ENV`,
`FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` (ver `.env.example`).

## Pendências que dependem do dono

- Identificador definitivo do app (hoje `com.example.gestaomli`, provisório) em `capacitor.config.ts`, Xcode e Gradle.
- Conta Apple Developer (Team ID, chave APNs .p8, assinatura) e Google Play Console.
- Projeto Firebase: `android/app/google-services.json` (sem ele o Android não recebe notificações) e conta de serviço.
- URL da política de privacidade e forma de exclusão de conta dentro do app (exigência das duas lojas).
- Migração 0072 aplicada no banco de produção.
- Links de e-mail (confirmação/recuperação) abrem o site; Universal Links/App Links precisam do Team ID e SHA-256.
- Nada foi enviado às lojas; aprovação não é garantida.
