/**
 * Restrições do iPhone (MDM). Cada item é uma chave oficial do payload `com.apple.applicationaccess`
 * (conferidas no esquema publicado pela Apple em github.com/apple/device-management).
 * Regra: "ligar" no painel = restringir; o valor enviado ao iPhone está em `value`.
 * A mesma lista de chaves é conferida no banco (0069, mdm_restriction_keys): mudou aqui, crie migração nova.
 */
export type Restriction = {
  key: string;
  value: boolean;
  label: string;
  help: string;
  /** A Apple só aplica em iPhone supervisionado (Apple Business ou Apple Configurator). */
  supervised: boolean;
  /** Efeito forte ou limite de versão que a pessoa precisa saber antes de ligar. */
  warn?: string;
};
export type RestrictionGroup = { id: string; title: string; items: Restriction[] };

const r = (key: string, label: string, help: string, o: { unsupervised?: true; warn?: string } = {}): Restriction => ({
  key, label, help, value: key.startsWith("force"), supervised: !o.unsupervised, ...(o.warn ? { warn: o.warn } : {}),
});
const OLD_264 = "A Apple está substituindo esta opção desde o iOS 26.4; em versões novas ela pode não ter efeito.";

export const DELAY_KEY = "forceDelayedSoftwareUpdates";
export const DELAY_DEFAULT = 30;
export const DELAY_MAX = 90;

export const RESTRICTION_GROUPS: RestrictionGroup[] = [
  { id: "protecao", title: "Proteção do aparelho", items: [
    r("allowEraseContentAndSettings", "Bloquear \"Apagar conteúdo e ajustes\"", "Tira dos Ajustes a opção de formatar o iPhone."),
    r("allowHostPairing", "Bloquear parear com computador", "O iPhone só pareia com o Mac que fez a supervisão. Sem certificado de supervisão, não pareia com nenhum."),
    r("allowUIConfigurationProfileInstallation", "Bloquear a instalação de perfis", "O cliente não instala perfis de configuração nem certificados."),
    r("allowAccountModification", "Bloquear a troca de contas", "Impede adicionar, mudar ou tirar contas, como a Conta Apple e o e-mail.", { warn: "Ligue só depois que o cliente entrar na Conta Apple dele." }),
    r("allowPasscodeModification", "Bloquear a troca do código", "O código de bloqueio não pode ser criado, trocado nem removido.", { warn: "Se o iPhone ainda não tem código, o cliente não consegue criar um." }),
    r("allowFingerprintForUnlock", "Bloquear Face ID e Touch ID", "O desbloqueio passa a ser só pelo código.", { unsupervised: true }),
    r("allowDeviceNameModification", "Bloquear a troca do nome do iPhone", "O nome do aparelho fica fixo."),
    r("forceAutomaticDateAndTime", "Forçar data e hora automáticas", "A data e a hora não podem ser mudadas à mão."),
    r("allowUSBRestrictedMode", "Desligar o Modo Restrito USB", "Acessórios USB conectam mesmo com o iPhone travado.", { warn: "Diminui a proteção: o padrão do iPhone é pedir o desbloqueio." }),
  ] },
  { id: "tela", title: "Câmera e tela", items: [
    r("allowCamera", "Bloquear a câmera", "O app Câmera some e nenhum app consegue fotografar.", { unsupervised: true }),
    r("allowScreenShot", "Bloquear captura e gravação de tela", "Capturas e gravações de tela não funcionam.", { unsupervised: true }),
    r("allowWallpaperModification", "Bloquear a troca do papel de parede", "O papel de parede atual não pode ser trocado."),
  ] },
  { id: "conexoes", title: "Conexões", items: [
    r("forceWiFiPowerOn", "Forçar o Wi-Fi ligado", "O Wi-Fi não desliga nos Ajustes, na Central de Controle nem pelo modo Avião."),
    r("allowBluetoothModification", "Bloquear mudanças no Bluetooth", "Os ajustes de Bluetooth ficam como estão."),
    r("allowPersonalHotspotModification", "Bloquear mudanças no Acesso Pessoal", "O compartilhamento de internet fica como está."),
    r("allowCellularPlanModification", "Bloquear mudanças no plano celular", "Os ajustes do plano da operadora não podem ser mudados (depende da operadora)."),
    r("allowESIMModification", "Bloquear adicionar ou remover eSIM", "O eSIM não pode ser adicionado, trocado nem apagado."),
    r("allowAirDrop", "Bloquear o AirDrop", "O AirDrop fica desligado."),
    r("allowVPNCreation", "Bloquear a criação de VPN", "O cliente não cria configurações de VPN."),
    r("allowFilesNetworkDriveAccess", "Bloquear servidores de rede no app Arquivos", "O app Arquivos não conecta a pastas de rede."),
    r("allowFilesUSBDriveAccess", "Bloquear pendrive e HD no app Arquivos", "O app Arquivos não abre dispositivos USB."),
    r("allowPairedWatch", "Bloquear parear com Apple Watch", "O iPhone não pareia com Apple Watch.", { warn: "Se já houver um Apple Watch pareado, ele é despareado e apagado." }),
  ] },
  { id: "apps", title: "Apps e compras", items: [
    r("allowAppInstallation", "Bloquear a App Store", "A App Store some: o cliente não instala nem atualiza apps."),
    r("allowAutomaticAppDownloads", "Bloquear downloads automáticos de apps", "Apps comprados em outros aparelhos não baixam sozinhos."),
    r("allowInAppPurchases", "Bloquear compras dentro dos apps", "Compras e assinaturas feitas dentro dos apps ficam bloqueadas.", { unsupervised: true }),
    r("allowSystemAppRemoval", "Bloquear apagar apps do sistema", "Os apps que vêm no iPhone não podem ser apagados."),
    r("allowAppClips", "Bloquear App Clips", "App Clips não abrem, e os que já existem são removidos."),
    r("allowSafari", "Bloquear o Safari", "O Safari some, e atalhos de sites na tela de início não abrem."),
    r("allowExplicitContent", "Bloquear conteúdo explícito", "Músicas, vídeos, notícias e podcasts marcados como explícitos ficam escondidos."),
    r("allowMusicService", "Bloquear o Apple Music", "O app Música funciona sem o serviço Apple Music."),
    r("allowNews", "Bloquear o Apple News", "O app News fica desligado."),
    r("allowGameCenter", "Bloquear o Game Center", "O Game Center fica desligado."),
    r("allowMultiplayerGaming", "Bloquear jogos multijogador", "Partidas com outras pessoas ficam bloqueadas."),
    r("allowAddingGameCenterFriends", "Bloquear adicionar amigos no Game Center", "O cliente não adiciona amigos no Game Center."),
  ] },
  { id: "icloud", title: "iCloud e dados", items: [
    r("allowCloudBackup", "Bloquear o backup no iCloud", "O iPhone não faz backup no iCloud.", { unsupervised: true }),
    r("allowCloudDocumentSync", "Bloquear documentos no iCloud", "Documentos e dados dos apps não sincronizam com o iCloud."),
    r("allowCloudPhotoLibrary", "Bloquear Fotos do iCloud", "As fotos não sincronizam com o iCloud.", { unsupervised: true, warn: "Fotos que ainda não foram baixadas por completo somem do iPhone." }),
    r("allowActivityContinuation", "Bloquear o Handoff", "O cliente não continua no iPhone o que começou em outro aparelho Apple.", { unsupervised: true }),
    r("allowManagedAppsCloudSync", "Bloquear iCloud nos apps gerenciados", "Apps instalados pelo MDM não usam o iCloud.", { unsupervised: true }),
    r("allowOpenFromManagedToUnmanaged", "Bloquear abrir arquivos de apps gerenciados em outros apps", "Arquivos de apps do MDM só abrem em apps do MDM.", { unsupervised: true }),
    r("allowOpenFromUnmanagedToManaged", "Bloquear abrir arquivos de outros apps em apps gerenciados", "Arquivos dos apps do cliente não abrem nos apps do MDM.", { unsupervised: true }),
  ] },
  { id: "senhas", title: "Senhas", items: [
    r("allowPasswordAutoFill", "Bloquear o preenchimento automático de senhas", "O iPhone não sugere nem preenche senhas."),
    r("allowPasswordSharing", "Bloquear compartilhar senhas", "Senhas não são compartilhadas por AirDrop nem pelo app Senhas."),
    r("allowPasswordProximityRequests", "Bloquear pedir senhas a aparelhos próximos", "O iPhone não pede senhas a aparelhos por perto."),
  ] },
  { id: "siri", title: "Siri e teclado", items: [
    r("allowAssistant", "Bloquear a Siri", "A Siri fica desligada.", { unsupervised: true, warn: OLD_264 }),
    r("allowAssistantWhileLocked", "Bloquear a Siri com o iPhone travado", "A Siri só responde com o iPhone desbloqueado (exige código definido).", { unsupervised: true, warn: OLD_264 }),
    r("allowDictation", "Bloquear o ditado", "O ditado por voz fica desligado.", { warn: OLD_264 }),
    r("allowDefinitionLookup", "Bloquear a consulta de definições", "A busca de definição de palavras fica desligada.", { warn: OLD_264 }),
    r("allowAutoCorrection", "Bloquear a correção automática", "O teclado não corrige as palavras.", { warn: OLD_264 }),
    r("allowPredictiveKeyboard", "Bloquear o teclado preditivo", "O teclado não sugere palavras.", { warn: OLD_264 }),
    r("allowKeyboardShortcuts", "Bloquear os atalhos do teclado", "Os atalhos de teclado ficam desligados.", { warn: OLD_264 }),
  ] },
  { id: "notificacoes", title: "Notificações e atualizações", items: [
    r("allowNotificationsModification", "Bloquear mudanças nas notificações", "Os ajustes de notificação ficam como estão."),
    r(DELAY_KEY, "Adiar as atualizações do iOS", "Versões novas do iOS só aparecem depois do prazo escolhido.", { warn: "A Apple removeu esta opção no iOS 27: nele, use a página de atualizações da política na NinjaOne." }),
    r("forceLimitAdTracking", "Limitar o rastreamento de anúncios", "Os apps não podem pedir para rastrear o cliente.", { unsupervised: true }),
  ] },
];

export const RESTRICTIONS: Restriction[] = RESTRICTION_GROUPS.flatMap((g) => g.items);

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export function searchRestrictions(q: string): RestrictionGroup[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return RESTRICTION_GROUPS;
  return RESTRICTION_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((i) => { const t = fold(`${i.label} ${i.help}`); return words.every((w) => t.includes(w)); }) }))
    .filter((g) => g.items.length > 0);
}

export type RestrictionProfile = {
  keys: string[];
  update_delay_days: number;
  revision: number;
  profile_uuid: string;
  payload_uuid: string;
  policy_id: number | null;
  policy_name: string | null;
  applied_revision: number | null;
  applied_at: string | null;
  updated_at: string;
  /** Política de bloqueio (0070): recebe o perfil de lockedPayload. */
  locked_policy_id: number | null;
  locked_policy_name: string | null;
  locked_applied_revision: number | null;
  locked_applied_at: string | null;
};

export type RestrictionState = "vazio" | "pendente" | "aplicado";
/** "aplicado" = a pessoa informou que colou esta versão na NinjaOne; o sistema não consegue conferir no iPhone. */
export function restrictionState(p: Pick<RestrictionProfile, "keys" | "revision" | "applied_revision"> | null): RestrictionState {
  if (!p || (p.keys.length === 0 && p.applied_revision === null)) return "vazio";
  return p.applied_revision === p.revision ? "aplicado" : "pendente";
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Perfil de configuração para o "Custom payload" da política iOS na NinjaOne. Só entram as restrições ligadas.
 * Identificadores e UUIDs são fixos por loja: a NinjaOne recusa a edição de um payload quando eles mudam.
 */
export function restrictionsPayload(p: PayloadInput): string {
  return payload(p, { title: "Restrições do iPhone", id: "GestaoMLI" });
}

/** Apps que continuam abrindo no iPhone bloqueado: Telefone e Ajustes. */
export const LOCKED_APPS = ["com.apple.mobilephone", "com.apple.Preferences"];
/** UUID próprio do perfil de bloqueio, fixo por loja porque deriva do UUID do perfil normal. */
const lockedUuid = (u: string) => ((parseInt(u.slice(0, 8), 16) ^ 0xb10cb10c) >>> 0).toString(16).padStart(8, "0") + u.slice(8);

/** Perfil da política de bloqueio: as mesmas restrições da loja e só os apps de LOCKED_APPS (exige iPhone supervisionado). */
export function lockedPayload(p: PayloadInput): string {
  return payload({ ...p, profile_uuid: lockedUuid(p.profile_uuid), payload_uuid: lockedUuid(p.payload_uuid) },
    { title: "Bloqueio do iPhone", id: "GestaoMLI.Bloqueio", apps: LOCKED_APPS });
}

type PayloadInput = Pick<RestrictionProfile, "keys" | "update_delay_days" | "profile_uuid" | "payload_uuid">;
function payload(p: PayloadInput, o: { title: string; id: string; apps?: string[] }): string {
  const on = new Set(p.keys);
  const items = RESTRICTIONS.filter((i) => on.has(i.key));
  const keys = items.flatMap((i) => [
    `      <key>${i.key}</key>`, `      <${i.value}/>`,
    ...(i.key === DELAY_KEY ? ["      <key>enforcedSoftwareUpdateDelay</key>", `      <integer>${p.update_delay_days}</integer>`] : []),
  ]);
  const meta = (pad: string, name: string, id: string, uuid: string, type: string) => [
    `${pad}<key>PayloadDisplayName</key>`, `${pad}<string>${xml(name)}</string>`,
    `${pad}<key>PayloadIdentifier</key>`, `${pad}<string>${id}.${uuid}</string>`,
    `${pad}<key>PayloadUUID</key>`, `${pad}<string>${uuid}</string>`,
    `${pad}<key>PayloadType</key>`, `${pad}<string>${type}</string>`,
    `${pad}<key>PayloadVersion</key>`, `${pad}<integer>1</integer>`,
  ];
  return [
    '<plist version="1.0">', "<dict>", "  <key>PayloadContent</key>", "  <array>", "    <dict>",
    ...keys,
    ...(o.apps ? ["      <key>allowListedAppBundleIDs</key>", "      <array>", ...o.apps.map((a) => `        <string>${a}</string>`), "      </array>"] : []),
    ...meta("      ", o.title, `${o.id}.Restricoes`, p.payload_uuid, "com.apple.applicationaccess"),
    "    </dict>", "  </array>",
    ...meta("  ", `Gestão MLI - ${o.title}`, `${o.id}.Perfil`, p.profile_uuid, "Configuration"),
    "</dict>", "</plist>", "",
  ].join("\n");
}
