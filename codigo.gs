/**
 * ORGANIZADOR ENTERPRISE 6.0 - ASSESSORIA COELHO
 * Desenvolvimento Técnico: Rodrigo Mateus Silva
 *
 * PRINCIPAIS RECURSOS (v6.0):
 * - Idempotência em duas camadas (CacheService + histórico persistente em PropertiesService)
 *   marcada somente após criação do protocolo PDF (evita falsos duplicados em erro fatal)
 * - Resolução resiliente da pasta raiz (fallback para o próximo arquivo acessível do lote)
 * - Retry idempotente com backoff exponencial no Drive (pastas, arquivos, PDF) e no Sheets
 * - Prevenção de colisões em O(1) em memória (elimina consultas N+1 no Drive) + truncamento seguro
 * - Extração inteligente com suporte a MAPA_PERGUNTAS, CNPJ, Observações, Competência com ano
 *   (ex.: "12/2025") e campos de data completa (YYYY-MM-DD / DD/MM/YYYY)
 * - Suporte a múltiplos destinatários (vírgula) e CC, saudação/marca 100% configuráveis
 * - Validação de tamanho máximo da logo antes do Base64 + cache automático
 * - Registro de envios SEM_ARQUIVOS, formatação condicional e links clicáveis (RichText) na planilha
 * - Notificação opcional via Webhook (Google Chat / Slack / Teams)
 * - Utilitários operacionais: instalarTrigger(), reprocessarRespostaPorId(),
 *   reprocessarUltimaResposta(), enviarRelatorioPendencias() e verificarConfiguracao()
 * - Override completo via ScriptProperties (texto, booleanos, números e JSON)
 */


// =====================================================================
//  CONFIGURAÇÃO  -  AJUSTE ESTES VALORES ANTES DE USAR
//  (Opcional: qualquer chave pode ser sobrescrita via ScriptProperties)
// =====================================================================
const CONFIG = {
  // E-mail(s) do escritório que recebem a notificação (aceita múltiplos separados por vírgula)
  EMAIL_DESTINO: "seuemail@dominio.com",

  // E-mail(s) em cópia (CC) na notificação do escritório (opcional, separados por vírgula)
  EMAIL_COPIA: "",

  // E-mail(s) para alertas de erro (se vazio, usa EMAIL_DESTINO; aceita vírgula)
  EMAIL_ALERTA_ERRO: "",

  // Nome exibido como remetente nos e-mails e no cabeçalho/rodapé do protocolo PDF
  NOME_REMETENTE: "Assessoria Coelho",

  // Saudação exibida no e-mail interno enviado para a equipe do escritório
  SAUDACAO_EQUIPE: "Olá, Lúcio e equipe.",

  // E-mail de resposta (reply-to) exibido ao cliente (opcional)
  EMAIL_RESPOSTA: "",

  // ID da imagem da logo no Google Drive (opcional; se ausente, usa cabeçalho em texto)
  ID_LOGO: "COLOQUE_O_ID_DA_LOGO_AQUI",

  // Tamanho máximo permitido para a imagem da logo em bytes (padrão: 500 KB)
  TAMANHO_MAX_LOGO_BYTES: 512000,

  // ID da pasta raiz no Drive (opcional; se vazio, usa a pasta pai do primeiro arquivo acessível)
  ID_PASTA_RAIZ: "",

  // ID da planilha que servirá de log/painel de envios (opcional)
  ID_PLANILHA_LOG: "COLOQUE_O_ID_DA_PLANILHA_DE_LOG_AQUI",

  // Nome da aba de registros dentro da planilha de log
  NOME_ABA_LOG: "Registros",

  // Nome da aba de cadastro de clientes usada pelo relatório periódico de pendências
  NOME_ABA_CLIENTES: "Clientes",

  // Fuso horário usado nas datas e protocolos
  FUSO_HORARIO: "America/Sao_Paulo",

  // Padroniza meses como "01 - JANEIRO" .. "12 - DEZEMBRO" para ordenação cronológica no Drive
  PADRONIZAR_MES_NUMERICO: true,

  // Envia o PDF do protocolo em anexo no e-mail de confirmação para o cliente
  ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE: true,

  // Registra na planilha de log envios recebidos sem arquivos anexados (status SEM_ARQUIVOS)
  REGISTRAR_ENVIO_SEM_ARQUIVOS: true,

  // Aplica links clicáveis (RichText) nas colunas de URL da planilha de log
  USAR_HYPERLINK_PLANILHA: true,

  // Comprimento máximo seguro para nomes de arquivos renomeados (compatível com Windows/ZIP)
  TAMANHO_MAX_NOME_ARQUIVO: 180,

  // URL de Webhook HTTPS opcional (Google Chat, Slack, Teams, Make, etc.)
  WEBHOOK_URL: "",

  // Mapeamento explícito opcional de perguntas do formulário por título exato
  // Ex.: { EMPRESA: "Razão Social", CNPJ: "CNPJ", MES: "Competência", ANO: "Ano", EMAIL: "E-mail", OBSERVACOES: "Observações" }
  MAPA_PERGUNTAS: {},

  // Tempo máximo (ms) aguardando o LockService em envios simultâneos
  TIMEOUT_LOCK_MS: 30000,

  // Quantidade de tentativas e atraso base (ms) em falhas transitórias do Drive/Sheets
  MAX_TENTATIVAS_RETRY: 3,
  DELAY_RETRY_MS: 500,

  // Permite sobrescrever configurações via PropertiesService.getScriptProperties()
  USAR_SCRIPT_PROPERTIES: true,

  // Persiste histórico recente de responseIds em PropertiesService além do CacheService (6h)
  IDEMPOTENCIA_PERSISTENTE: true
};

const PLACEHOLDERS_NAO_CONFIGURADOS = [
  "COLOQUE_",
  "SEUEMAIL@DOMINIO.COM"
];

const NOMES_RESERVADOS_WINDOWS = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;
const CHAVE_PROPRIEDADE_IDEMPOTENCIA = "PROC_IDS_HIST_V1";
const MAX_ITENS_IDEMPOTENCIA_PERSISTENTE = 150;
const TTL_IDEMPOTENCIA_PERSISTENTE_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias

const MAPA_MESES = [
  { num: "01", nome: "JANEIRO", abrev: "JAN" },
  { num: "02", nome: "FEVEREIRO", abrev: "FEV" },
  { num: "03", nome: "MARCO", abrev: "MAR" },
  { num: "04", nome: "ABRIL", abrev: "ABR" },
  { num: "05", nome: "MAIO", abrev: "MAI" },
  { num: "06", nome: "JUNHO", abrev: "JUN" },
  { num: "07", nome: "JULHO", abrev: "JUL" },
  { num: "08", nome: "AGOSTO", abrev: "AGO" },
  { num: "09", nome: "SETEMBRO", abrev: "SET" },
  { num: "10", nome: "OUTUBRO", abrev: "OUT" },
  { num: "11", nome: "NOVEMBRO", abrev: "NOV" },
  { num: "12", nome: "DEZEMBRO", abrev: "DEZ" }
];


// =====================================================================
//  FUNÇÃO PRINCIPAL (acionada pelo gatilho "ao enviar formulário")
// =====================================================================
function aoEnviarFormulario(e) {
  return processarEventoFormulario(e, {});
}

function processarEventoFormulario(e, opcoes) {
  const opts = opcoes || {};
  const cfg = obterConfiguracao();
  const lock = LockService.getScriptLock();
  let lockAdquirido = false;

  const anoAtual = Utilities.formatDate(new Date(), cfg.FUSO_HORARIO, "yyyy");
  const contextoErro = {
    protocoloId: "",
    empresa: "EMPRESA_DESCONHECIDA",
    cnpj: "",
    mes: "MES_NAO_INFORMADO",
    ano: anoAtual,
    emailCliente: "",
    qtdArquivos: 0
  };

  try {
    if (!e || !e.response || typeof e.response.getItemResponses !== "function") {
      throw new Error(
        "Evento de formulário inválido ou ausente. Esta função deve ser executada pelo gatilho 'Ao enviar formulário'."
      );
    }

    // Garante que dois envios simultâneos não criem pastas duplicadas
    lockAdquirido = lock.tryLock(cfg.TIMEOUT_LOCK_MS);
    if (!lockAdquirido) {
      throw new Error(
        `Tempo limite excedido (${cfg.TIMEOUT_LOCK_MS}ms) ao aguardar bloqueio de concorrência (LockService).`
      );
    }

    // Extrai e valida todos os campos do formulário
    const dados = extrairDadosFormulario(e, cfg);
    contextoErro.empresa = dados.nomeEmpresa;
    contextoErro.cnpj = dados.cnpj;
    contextoErro.mes = dados.mesReferencia;
    contextoErro.ano = dados.anoReferencia;
    contextoErro.emailCliente = dados.emailCliente;

    // Evita reprocessamento caso o Google Forms dispare o gatilho em duplicidade
    if (!opts.ignorarIdempotencia && dados.responseId && jaProcessado(dados.responseId, cfg)) {
      console.log(`Envio duplicado ignorado (responseId: ${dados.responseId}).`);
      return { status: "DUPLICADO", responseId: dados.responseId };
    }

    // Se não veio arquivo, encerra sem criar pastas nem disparar e-mails (mas opcionalmente registra no log)
    if (dados.idsArquivos.length === 0) {
      console.log("Envio sem arquivos anexados. Nenhum processamento de Drive necessário.");
      if (cfg.REGISTRAR_ENVIO_SEM_ARQUIVOS) {
        registrarLog(
          {
            protocoloId: "N/A",
            empresa: dados.nomeEmpresa,
            mes: dados.mesReferencia,
            ano: dados.anoReferencia,
            emailCliente: dados.emailCliente,
            qtdArquivos: 0,
            tamanhoTotal: "0 B",
            status: "SEM_ARQUIVOS",
            linkPasta: "",
            linkProtocolo: "",
            observacoes: "Envio recebido sem arquivos anexados"
          },
          cfg
        );
      }
      return {
        status: "SEM_ARQUIVOS",
        empresa: dados.nomeEmpresa,
        mes: dados.mesReferencia,
        ano: dados.anoReferencia
      };
    }

    const agora = new Date();
    const dataHora = Utilities.formatDate(agora, cfg.FUSO_HORARIO, "dd/MM/yyyy 'às' HH:mm:ss");
    const protocoloId = gerarNumeroProtocolo(agora, cfg.FUSO_HORARIO);
    contextoErro.protocoloId = protocoloId;

    // ---- Cria/obtém estrutura de pastas com retry: Raiz / Empresa / Ano / Mês ----
    const pastaRaizDocs = obterPastaRaiz(dados.idsArquivos, cfg);
    const pastaEmpresa = executarComRetry(() => getOrCreateFolder(pastaRaizDocs, dados.nomeEmpresa), cfg);
    const pastaAno = executarComRetry(() => getOrCreateFolder(pastaEmpresa, dados.anoReferencia), cfg);
    const pastaMes = executarComRetry(() => getOrCreateFolder(pastaAno, dados.mesReferencia), cfg);

    // ---- Renomeia e move cada arquivo com retry idempotente e isolamento de falha ----
    const resultadoArquivos = processarArquivos(
      dados.idsArquivos,
      dados.nomeEmpresa,
      dados.mesReferencia,
      dados.anoReferencia,
      pastaMes,
      cfg
    );

    const arquivosProcessados = resultadoArquivos.sucessos;
    const falhasArquivos = resultadoArquivos.falhas;
    contextoErro.qtdArquivos = arquivosProcessados.length;

    if (arquivosProcessados.length === 0) {
      const resumoFalhas = falhasArquivos.map(f => `${f.id}: ${f.erro}`).join("; ");
      throw new Error(`Nenhum arquivo pôde ser processado. Detalhes: ${resumoFalhas}`);
    }

    const tamanhoTotalBytes = arquivosProcessados.reduce((acc, arq) => acc + arq.tamanhoBytes, 0);
    const tamanhoTotalFormatado = formatarTamanhoArquivo(tamanhoTotalBytes);

    // ---- Gera protocolo em PDF ----
    const protocolo = gerarProtocoloPDF(
      {
        protocoloId: protocoloId,
        empresa: dados.nomeEmpresa,
        cnpj: dados.cnpj,
        mes: dados.mesReferencia,
        ano: dados.anoReferencia,
        dataHora: dataHora,
        emailCliente: dados.emailCliente,
        observacoesCliente: dados.observacoesCliente,
        arquivos: arquivosProcessados,
        tamanhoTotalFormatado: tamanhoTotalFormatado,
        falhasArquivos: falhasArquivos
      },
      pastaMes,
      cfg
    );

    // Marca como processado somente após arquivos movidos E protocolo PDF salvo com sucesso
    if (dados.responseId) {
      marcarComoProcessado(dados.responseId, cfg);
    }

    const observacoes = [];
    if (falhasArquivos.length > 0) {
      observacoes.push(`${falhasArquivos.length} arquivo(s) falharam ao mover`);
    }

    // ---- Notifica o escritório (falha isolada não desfaz o protocolo) ----
    const linkPastaMes = pastaMes.getUrl();
    try {
      enviarEmailNotificacao(
        {
          destinatario: cfg.EMAIL_DESTINO,
          copia: cfg.EMAIL_COPIA,
          protocoloId: protocoloId,
          empresa: dados.nomeEmpresa,
          cnpj: dados.cnpj,
          mes: dados.mesReferencia,
          ano: dados.anoReferencia,
          dataHora: dataHora,
          emailCliente: dados.emailCliente,
          observacoesCliente: dados.observacoesCliente,
          arquivos: arquivosProcessados,
          tamanhoTotalFormatado: tamanhoTotalFormatado,
          linkProtocolo: protocolo.url,
          linkPasta: linkPastaMes,
          falhasArquivos: falhasArquivos
        },
        cfg
      );
    } catch (erroEmailEscritorio) {
      console.error("Falha ao enviar e-mail ao escritório: " + erroEmailEscritorio.toString());
      observacoes.push("Erro e-mail escritório: " + erroEmailEscritorio.message);
    }

    // ---- Confirma para o cliente (se informou um e-mail válido) ----
    if (dados.emailCliente) {
      if (validarEmail(dados.emailCliente)) {
        try {
          enviarConfirmacaoCliente(
            {
              emailCliente: dados.emailCliente,
              protocoloId: protocoloId,
              empresa: dados.nomeEmpresa,
              cnpj: dados.cnpj,
              mes: dados.mesReferencia,
              ano: dados.anoReferencia,
              dataHora: dataHora,
              arquivos: arquivosProcessados,
              anexoProtocolo: cfg.ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE ? protocolo.blob : null
            },
            cfg
          );
        } catch (erroEmailCliente) {
          console.error("Falha ao enviar confirmação ao cliente: " + erroEmailCliente.toString());
          observacoes.push("Erro e-mail cliente: " + erroEmailCliente.message);
        }
      } else {
        console.log(`Aviso: E-mail do cliente inválido e ignorado: "${dados.emailCliente}"`);
        observacoes.push(`E-mail cliente inválido (${dados.emailCliente})`);
      }
    }

    // ---- Notificação opcional via Webhook (Google Chat / Slack / Teams) ----
    if (estaConfigurado(cfg.WEBHOOK_URL)) {
      try {
        enviarNotificacaoWebhook(
          {
            protocoloId: protocoloId,
            empresa: dados.nomeEmpresa,
            cnpj: dados.cnpj,
            mes: dados.mesReferencia,
            ano: dados.anoReferencia,
            dataHora: dataHora,
            qtdArquivos: arquivosProcessados.length,
            tamanhoTotalFormatado: tamanhoTotalFormatado,
            status: observacoes.length === 0 ? "OK" : "PARCIAL",
            linkPasta: linkPastaMes,
            linkProtocolo: protocolo.url,
            observacoesCliente: dados.observacoesCliente
          },
          cfg
        );
      } catch (erroWebhook) {
        console.error("Falha ao enviar notificação via webhook: " + erroWebhook.toString());
        observacoes.push("Erro webhook: " + erroWebhook.message);
      }
    }

    const statusFinal = observacoes.length === 0 ? "OK" : "PARCIAL";
    const observacoesPlanilha = observacoes.slice();
    if (dados.cnpj) {
      observacoesPlanilha.push(`CNPJ: ${dados.cnpj}`);
    }
    if (dados.observacoesCliente) {
      observacoesPlanilha.push(`Obs. cliente: ${dados.observacoesCliente}`);
    }

    // ---- Registra no painel/log ----
    const logOk = registrarLog(
      {
        protocoloId: protocoloId,
        empresa: dados.nomeEmpresa,
        mes: dados.mesReferencia,
        ano: dados.anoReferencia,
        emailCliente: dados.emailCliente,
        qtdArquivos: arquivosProcessados.length,
        tamanhoTotal: tamanhoTotalFormatado,
        status: statusFinal,
        linkPasta: linkPastaMes,
        linkProtocolo: protocolo.url,
        observacoes: observacoesPlanilha.join(" | ")
      },
      cfg
    );

    if (!logOk && estaConfigurado(cfg.ID_PLANILHA_LOG)) {
      observacoes.push("Falha ao gravar na planilha de log");
    }

    return {
      status: statusFinal,
      protocoloId: protocoloId,
      empresa: dados.nomeEmpresa,
      cnpj: dados.cnpj,
      mes: dados.mesReferencia,
      ano: dados.anoReferencia,
      observacoesCliente: dados.observacoesCliente,
      qtdArquivos: arquivosProcessados.length,
      linkPasta: linkPastaMes,
      linkProtocolo: protocolo.url,
      observacoes: observacoes
    };

  } catch (error) {
    console.error("Falha no processamento: " + (error && error.stack ? error.stack : error));

    // Registra também o erro no painel para visibilidade operacional
    registrarLog(
      {
        protocoloId: contextoErro.protocoloId || "N/A",
        empresa: contextoErro.empresa,
        mes: contextoErro.mes,
        ano: contextoErro.ano,
        emailCliente: contextoErro.emailCliente,
        qtdArquivos: contextoErro.qtdArquivos,
        tamanhoTotal: "0 B",
        status: "ERRO",
        linkPasta: "",
        linkProtocolo: "",
        observacoes: error && error.message ? error.message : String(error)
      },
      cfg
    );

    // Avisa o administrador por e-mail com contexto completo do erro
    enviarAlertaErro(error, contextoErro, cfg);

    return {
      status: "ERRO",
      erro: error && error.message ? error.message : String(error)
    };

  } finally {
    if (lockAdquirido) {
      lock.releaseLock();
    }
  }
}


// =====================================================================
//  EXTRAÇÃO E VALIDAÇÃO DOS DADOS DO FORMULÁRIO
// =====================================================================
function extrairDadosFormulario(e, cfg) {
  const itemResponses = e.response.getItemResponses() || [];
  const responseId = (typeof e.response.getId === "function") ? String(e.response.getId() || "") : "";

  let nomeEmpresa = "EMPRESA_DESCONHECIDA";
  let cnpj = "";
  let mesReferencia = "MES_NAO_INFORMADO";
  let anoReferencia = Utilities.formatDate(new Date(), cfg.FUSO_HORARIO, "yyyy");
  let anoExplicitamenteDefinido = false;
  let emailCliente = "";
  let observacoesCliente = "";
  const idsArquivos = [];
  const idsVistos = {};

  // Normaliza mapa explícito de perguntas, se configurado
  const mapaRaw = (cfg && cfg.MAPA_PERGUNTAS && typeof cfg.MAPA_PERGUNTAS === "object")
    ? cfg.MAPA_PERGUNTAS
    : {};
  const mapaNorm = {
    EMPRESA: mapaRaw.EMPRESA ? normalizar(mapaRaw.EMPRESA) : "",
    CNPJ: mapaRaw.CNPJ ? normalizar(mapaRaw.CNPJ) : "",
    MES: mapaRaw.MES ? normalizar(mapaRaw.MES) : "",
    ANO: mapaRaw.ANO ? normalizar(mapaRaw.ANO) : "",
    EMAIL: mapaRaw.EMAIL ? normalizar(mapaRaw.EMAIL) : "",
    OBSERVACOES: mapaRaw.OBSERVACOES ? normalizar(mapaRaw.OBSERVACOES) : ""
  };

  // Captura e-mail coletado nativamente pelo Google Forms (se habilitado)
  if (typeof e.response.getRespondentEmail === "function") {
    const emailNativo = e.response.getRespondentEmail();
    if (emailNativo && String(emailNativo).trim()) {
      emailCliente = String(emailNativo).trim();
    }
  }

  itemResponses.forEach(response => {
    if (!response) return;
    const item = response.getItem();
    if (!item) return;

    const resposta = response.getResponse();
    const tipoItem = item.getType();

    // 1. Uploads de arquivo (acumula múltiplos campos FILE_UPLOAD sem sobrescrever)
    if (tipoItem === FormApp.ItemType.FILE_UPLOAD) {
      const lista = Array.isArray(resposta)
        ? resposta
        : (typeof resposta === "string" && resposta.trim() ? [resposta.trim()] : []);

      lista.forEach(id => {
        const idLimpo = id !== null && id !== undefined ? String(id).trim() : "";
        if (idLimpo && !idsVistos[idLimpo]) {
          idsVistos[idLimpo] = true;
          idsArquivos.push(idLimpo);
        }
      });
      return;
    }

    if (resposta === null || resposta === undefined) return;
    const valorTexto = Array.isArray(resposta) ? resposta.join(" ").trim() : String(resposta).trim();
    if (!valorTexto) return;

    const tituloNorm = normalizar(item.getTitle());

    // 2. Correspondência explícita via MAPA_PERGUNTAS (prioridade máxima)
    if (mapaNorm.EMAIL && tituloNorm === mapaNorm.EMAIL) {
      emailCliente = valorTexto.toLowerCase();
      return;
    }
    if (mapaNorm.CNPJ && tituloNorm === mapaNorm.CNPJ) {
      cnpj = formatarCnpj(valorTexto);
      return;
    }
    if (mapaNorm.EMPRESA && tituloNorm === mapaNorm.EMPRESA) {
      const empresaMapeada = sanitizarNomeArquivo(normalizar(valorTexto));
      if (empresaMapeada) nomeEmpresa = empresaMapeada;
      return;
    }
    if (mapaNorm.OBSERVACOES && tituloNorm === mapaNorm.OBSERVACOES) {
      observacoesCliente = limparObservacao(valorTexto);
      return;
    }
    if (
      (mapaNorm.MES && tituloNorm === mapaNorm.MES) ||
      (mapaNorm.ANO && tituloNorm === mapaNorm.ANO)
    ) {
      if (mapaNorm.MES && tituloNorm === mapaNorm.MES) {
        const mesLimpo = normalizarMes(valorTexto, cfg.PADRONIZAR_MES_NUMERICO);
        if (mesLimpo) mesReferencia = mesLimpo;
        if (!anoExplicitamenteDefinido) {
          const anoEmbutido = extrairAnoExplicito(valorTexto);
          if (anoEmbutido) anoReferencia = anoEmbutido;
        }
      }
      if (mapaNorm.ANO && tituloNorm === mapaNorm.ANO) {
        const anoLimpo = normalizarAno(valorTexto);
        if (anoLimpo) {
          anoReferencia = anoLimpo;
          anoExplicitamenteDefinido = true;
        }
      }
      return;
    }

    // 3. E-mail do cliente (verificado antes de "empresa" para não confundir "E-mail da Empresa")
    if (/\bE-?MAIL\b/.test(tituloNorm)) {
      emailCliente = valorTexto.toLowerCase();
      return;
    }

    // 4. CNPJ (verificado antes de "empresa" para não confundir "CNPJ da Empresa")
    if (/\bCNPJ\b/.test(tituloNorm) || /\bCPF\s*\/?\s*CNPJ\b/.test(tituloNorm)) {
      cnpj = formatarCnpj(valorTexto);
      return;
    }

    // 5. Mês e/ou Ano de referência (suporta separados, combinados "Mês/Ano", "Competência: 12/2025" e DATE)
    const ehCampoMes =
      /\bMES\b/.test(tituloNorm) ||
      /\bCOMPETENCIA\b/.test(tituloNorm) ||
      /\bPERIODO\b/.test(tituloNorm);
    const ehCampoAno = /\bANO\b/.test(tituloNorm);

    if (ehCampoMes || ehCampoAno) {
      if (ehCampoMes) {
        const mesLimpo = normalizarMes(valorTexto, cfg.PADRONIZAR_MES_NUMERICO);
        if (mesLimpo) {
          mesReferencia = mesLimpo;
        }
        // Se o valor de Competência/Mês trouxer ano explícito (ex.: "12/2025", "2025-12-01"), aproveita-o
        if (!ehCampoAno && !anoExplicitamenteDefinido) {
          const anoEmbutido = extrairAnoExplicito(valorTexto);
          if (anoEmbutido) {
            anoReferencia = anoEmbutido;
          }
        }
      }
      if (ehCampoAno) {
        const anoLimpo = normalizarAno(valorTexto);
        if (anoLimpo) {
          anoReferencia = anoLimpo;
          anoExplicitamenteDefinido = true;
        }
      }
      return;
    }

    // 6. Nome da empresa (evita falsos positivos como "Telefone da empresa" ou "Plano de Contas")
    if (
      tituloNorm.includes("NOME DA SUA EMPRESA") ||
      tituloNorm.includes("NOME DA EMPRESA") ||
      tituloNorm.includes("RAZAO SOCIAL") ||
      tituloNorm.includes("NOME FANTASIA") ||
      tituloNorm.includes("IDENTIFICACAO DA EMPRESA") ||
      /^EMPRESA\b/.test(tituloNorm) ||
      /^SUA EMPRESA\b/.test(tituloNorm) ||
      /^CLIENTE\b/.test(tituloNorm)
    ) {
      const empresaNormalizada = sanitizarNomeArquivo(normalizar(valorTexto));
      if (empresaNormalizada) {
        nomeEmpresa = empresaNormalizada;
      }
      return;
    }

    // 7. Observações / comentários opcionais do cliente
    if (
      /\bOBSERVAC(AO|OES)\b/.test(tituloNorm) ||
      /\bCOMENTARIOS?\b/.test(tituloNorm) ||
      /\bRECADO\b/.test(tituloNorm) ||
      /\bMENSAGEM\b/.test(tituloNorm)
    ) {
      observacoesCliente = limparObservacao(valorTexto);
    }
  });

  return {
    responseId: responseId,
    nomeEmpresa: nomeEmpresa,
    cnpj: cnpj,
    mesReferencia: mesReferencia,
    anoReferencia: anoReferencia,
    emailCliente: emailCliente,
    observacoesCliente: observacoesCliente,
    idsArquivos: idsArquivos
  };
}


// =====================================================================
//  ORGANIZAÇÃO DE PASTAS E PROCESSAMENTO DE ARQUIVOS
// =====================================================================
function obterPastaRaiz(idsArquivos, cfg) {
  if (estaConfigurado(cfg.ID_PASTA_RAIZ)) {
    return executarComRetry(() => DriveApp.getFolderById(cfg.ID_PASTA_RAIZ), cfg);
  }

  const listaIds = Array.isArray(idsArquivos) ? idsArquivos : [idsArquivos];
  let ultimoErro = null;

  for (let i = 0; i < listaIds.length; i++) {
    const arquivoId = listaIds[i];
    if (!arquivoId) continue;
    try {
      return executarComRetry(() => {
        const arquivo = DriveApp.getFileById(arquivoId);
        const parents = arquivo.getParents();
        return parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
      }, cfg);
    } catch (erro) {
      ultimoErro = erro;
      console.error(`Aviso: Não foi possível obter pasta pai via arquivo ID ${arquivoId}: ${erro.message || erro}`);
    }
  }

  throw new Error(
    `Não foi possível determinar a pasta raiz de destino a partir dos arquivos enviados` +
    (ultimoErro ? ` (${ultimoErro.message || ultimoErro})` : ".")
  );
}

function listarNomesArquivosPasta(pastaDestino, cfg) {
  if (!pastaDestino || typeof pastaDestino.getFiles !== "function") {
    return null;
  }

  return executarComRetry(() => {
    const nomes = new Set();
    const iterador = pastaDestino.getFiles();
    while (iterador.hasNext()) {
      const arq = iterador.next();
      if (arq && typeof arq.getName === "function") {
        nomes.add(String(arq.getName()).toLowerCase());
      }
    }
    return nomes;
  }, cfg);
}

function processarArquivos(idsArquivos, empresa, mes, ano, pastaDestino, cfg) {
  const sucessos = [];
  const falhas = [];
  const prefixoBase = `${sanitizarNomeArquivo(empresa)} - ${sanitizarNomeArquivo(mes)} - ${sanitizarNomeArquivo(ano)}`;
  const maxNome = Number(cfg && cfg.TAMANHO_MAX_NOME_ARQUIVO) || 180;

  // Carrega nomes existentes na pasta uma única vez para evitar chamadas N+1 ao Drive
  const nomesExistentes = listarNomesArquivosPasta(pastaDestino, cfg);

  idsArquivos.forEach(id => {
    // Estado preservado entre tentativas de retry para manter nomeOriginal intacto e operação idempotente
    const estado = {
      nomeOriginal: null,
      tamanhoBytes: 0,
      nomeFinal: null
    };

    try {
      const info = executarComRetry(() => {
        const arquivo = DriveApp.getFileById(id);

        if (estado.nomeOriginal === null) {
          estado.nomeOriginal = arquivo.getName();
          estado.tamanhoBytes = typeof arquivo.getSize === "function" ? arquivo.getSize() : 0;

          const nomeOriginalSeguro = sanitizarNomeArquivo(estado.nomeOriginal) || `arquivo_${id}`;
          const nomeComPrefixo = nomeOriginalSeguro.toUpperCase().startsWith(prefixoBase.toUpperCase() + " - ")
            ? nomeOriginalSeguro
            : `${prefixoBase} - ${nomeOriginalSeguro}`;

          const nomeTruncado = truncarNomeArquivo(nomeComPrefixo, maxNome);
          estado.nomeFinal = gerarNomeArquivoUnico(pastaDestino, nomeTruncado, nomesExistentes, maxNome);
        }

        if (arquivo.getName() !== estado.nomeFinal) {
          arquivo.setName(estado.nomeFinal);
        }

        arquivo.moveTo(pastaDestino);

        return {
          id: id,
          nomeOriginal: estado.nomeOriginal,
          nomeFinal: estado.nomeFinal,
          tamanhoBytes: estado.tamanhoBytes,
          tamanhoFormatado: formatarTamanhoArquivo(estado.tamanhoBytes),
          url: typeof arquivo.getUrl === "function" ? arquivo.getUrl() : ""
        };
      }, cfg);

      if (nomesExistentes && info.nomeFinal) {
        nomesExistentes.add(info.nomeFinal.toLowerCase());
      }
      sucessos.push(info);
    } catch (erro) {
      console.error(`Falha ao processar arquivo ID ${id}: ${erro.toString()}`);
      falhas.push({
        id: id,
        erro: erro && erro.message ? erro.message : String(erro)
      });
    }
  });

  return { sucessos: sucessos, falhas: falhas };
}

function gerarNomeArquivoUnico(pastaDestino, nomeDesejado, nomesExistentes, maxComprimento) {
  const existe = candidato => {
    if (nomesExistentes) {
      return nomesExistentes.has(candidato.toLowerCase());
    }
    return arquivoExisteNaPasta(pastaDestino, candidato);
  };

  if (!existe(nomeDesejado)) {
    return nomeDesejado;
  }

  const maxLen = Number(maxComprimento) > 20 ? Number(maxComprimento) : 180;
  const ultimoPonto = nomeDesejado.lastIndexOf(".");
  const temExtensao = ultimoPonto > 0 && ultimoPonto < nomeDesejado.length - 1;
  const baseOriginal = temExtensao ? nomeDesejado.slice(0, ultimoPonto) : nomeDesejado;
  const extensao = temExtensao ? nomeDesejado.slice(ultimoPonto) : "";

  let contador = 2;
  let candidato = montarNomeComSufixo(baseOriginal, extensao, contador, maxLen);
  while (existe(candidato) && contador < 1000) {
    contador++;
    candidato = montarNomeComSufixo(baseOriginal, extensao, contador, maxLen);
  }

  return candidato;
}

function montarNomeComSufixo(base, extensao, contador, maxLen) {
  const sufixo = ` (${contador})`;
  const limiteBase = Math.max(1, maxLen - sufixo.length - extensao.length);
  const baseAjustada = base.length > limiteBase ? base.slice(0, limiteBase).trim() : base;
  return `${baseAjustada}${sufixo}${extensao}`;
}

function arquivoExisteNaPasta(pasta, nomeArquivo) {
  const arquivos = pasta.getFilesByName(nomeArquivo);
  return arquivos.hasNext();
}


// =====================================================================
//  GERA O PROTOCOLO EM PDF
// =====================================================================
function gerarProtocoloPDF(dados, pastaDestino, cfg) {
  const maxNome = Number(cfg && cfg.TAMANHO_MAX_NOME_ARQUIVO) || 180;
  const nomeMarca = (cfg && cfg.NOME_REMETENTE) ? String(cfg.NOME_REMETENTE).trim() : "Portal de Documentos";
  const nomeDoc = truncarNomeArquivo(
    sanitizarNomeArquivo(`PROTOCOLO - ${dados.protocoloId} - ${dados.empresa} - ${dados.mes} ${dados.ano}.pdf`),
    maxNome
  );

  // 1. Prepara a logo (com validação de tamanho, cache em Base64 e fallback visual)
  const imgDataUrl = obterLogoDataUrl(cfg);
  const cabecalhoVisualHtml = imgDataUrl
    ? `<div style="text-align: center; margin-bottom: 24px;">
         <img src="${imgDataUrl}" style="max-width: 480px; max-height: 140px; height: auto;" alt="${escaparHtml(nomeMarca)}" />
       </div>`
    : `<div style="text-align: center; margin-bottom: 24px; padding: 16px; background-color: #1a1a1a; border-bottom: 4px solid #d4af37;">
         <span style="color: #d4af37; font-size: 22px; font-weight: bold; letter-spacing: 2px;">
           ${escaparHtml(nomeMarca.toUpperCase())}
         </span>
       </div>`;

  // 2. Monta a tabela de arquivos com escape HTML seguro
  const linhasTabelaHtml = dados.arquivos.map((arq, idx) => {
    const bgLinha = idx % 2 === 0 ? "#ffffff" : "#f9f9f9";
    return `
      <tr style="background-color: ${bgLinha};">
        <td style="padding: 8px 10px; border: 1px solid #e0e0e0; text-align: center; width: 40px;">${idx + 1}</td>
        <td style="padding: 8px 10px; border: 1px solid #e0e0e0; font-family: 'Courier New', Courier, monospace; font-size: 11px;">${escaparHtml(arq.nomeOriginal)}</td>
        <td style="padding: 8px 10px; border: 1px solid #e0e0e0; text-align: right; white-space: nowrap; width: 90px;">${escaparHtml(arq.tamanhoFormatado)}</td>
      </tr>
    `;
  }).join("");

  const linhaCnpj = dados.cnpj
    ? `<strong style="color: #000000;">CNPJ:</strong> ${escaparHtml(dados.cnpj)}<br>`
    : "";

  const linhaEmailCliente = dados.emailCliente
    ? `<strong style="color: #000000;">E-mail do Remetente:</strong> ${escaparHtml(dados.emailCliente)}<br>`
    : "";

  const blocoObsClienteHtml = dados.observacoesCliente
    ? `<div style="background-color: #f9fafb; border-left: 4px solid #6b7280; padding: 12px; margin-top: 18px; font-size: 12px; color: #222222;">
         <strong>Observações do Cliente:</strong> ${escaparHtml(dados.observacoesCliente)}
       </div>`
    : "";

  const avisoParcialHtml = (dados.falhasArquivos && dados.falhasArquivos.length > 0)
    ? `<div style="background-color: #fff8e1; border-left: 4px solid #f59e0b; padding: 12px; margin-top: 20px; font-size: 12px; color: #78350f;">
         <strong>Observação:</strong> ${dados.falhasArquivos.length} arquivo(s) não puderam ser processados automaticamente e foram reportados à equipe para verificação.
       </div>`
    : "";

  // 3. Tema claro corporativo com identidade visual ouro/preto
  const html = `
    <div style="background-color: #ffffff; color: #000000; font-family: Arial, sans-serif; padding: 36px;">

      ${cabecalhoVisualHtml}

      <h2 style="color: #000000; text-align: center; border-bottom: 2px solid #d4af37; padding-bottom: 10px; margin-bottom: 24px; text-transform: uppercase;">
        Protocolo Digital de Recebimento
      </h2>

      <div style="text-align: right; margin-bottom: 16px; font-size: 12px; color: #444444;">
        <strong>Nº do Protocolo:</strong>
        <span style="font-family: 'Courier New', Courier, monospace; background-color: #f5f5f5; padding: 3px 8px; border: 1px solid #d4af37;">
          ${escaparHtml(dados.protocoloId)}
        </span>
      </div>

      <h3 style="color: #000000; margin-bottom: 12px;">Detalhes da Entrega:</h3>

      <div style="background-color: #f5f5f5; border-left: 4px solid #d4af37; padding: 15px; margin-bottom: 26px; font-size: 13px; line-height: 1.8;">
        <strong style="color: #000000;">Data/Hora do Envio:</strong> ${escaparHtml(dados.dataHora)}<br>
        <strong style="color: #000000;">Empresa Cliente:</strong> ${escaparHtml(dados.empresa)}<br>
        ${linhaCnpj}
        <strong style="color: #000000;">Mês de Referência:</strong> ${escaparHtml(dados.mes)}<br>
        <strong style="color: #000000;">Ano de Referência:</strong> ${escaparHtml(dados.ano)}<br>
        ${linhaEmailCliente}
        <strong style="color: #000000;">Total de Documentos:</strong> ${dados.arquivos.length} (${escaparHtml(dados.tamanhoTotalFormatado)})
      </div>

      <h3 style="color: #000000; margin-bottom: 12px;">Documentos Recebidos:</h3>

      <table style="width: 100%; border-collapse: collapse; font-size: 12px; color: #000000;">
        <thead>
          <tr style="background-color: #1a1a1a; color: #d4af37;">
            <th style="padding: 8px 10px; border: 1px solid #1a1a1a; text-align: center;">#</th>
            <th style="padding: 8px 10px; border: 1px solid #1a1a1a; text-align: left;">Nome Original do Arquivo</th>
            <th style="padding: 8px 10px; border: 1px solid #1a1a1a; text-align: right;">Tamanho</th>
          </tr>
        </thead>
        <tbody>
          ${linhasTabelaHtml}
        </tbody>
      </table>

      ${blocoObsClienteHtml}
      ${avisoParcialHtml}

      <hr style="border: 0; border-top: 1px solid #cccccc; margin-top: 48px; margin-bottom: 16px;">

      <div style="text-align: center;">
        <p style="color: #555555; font-style: italic; font-size: 11px; margin-bottom: 5px;">
          Este é um protocolo gerado automaticamente e serve como comprovante de entrega para ${escaparHtml(nomeMarca)}.
        </p>
        <p style="color: #000000; font-weight: bold; font-size: 10px;">
          Desenvolvido por: Rodrigo Mateus Silva
        </p>
      </div>

    </div>
  `;

  // 4. Converte para PDF e salva na pasta de destino
  const blob = Utilities.newBlob(html, MimeType.HTML).getAs(MimeType.PDF);
  blob.setName(nomeDoc);
  const arquivoPDF = executarComRetry(() => pastaDestino.createFile(blob), cfg);

  return {
    id: typeof arquivoPDF.getId === "function" ? arquivoPDF.getId() : "",
    nome: nomeDoc,
    url: arquivoPDF.getUrl(),
    blob: blob
  };
}

function obterLogoDataUrl(cfg) {
  if (!estaConfigurado(cfg.ID_LOGO)) {
    return "";
  }

  const chaveCache = "LOGO_DATA_URL_" + cfg.ID_LOGO;

  // Tenta ler do cache para evitar re-download e re-codificação a cada envio
  try {
    if (typeof CacheService !== "undefined" && CacheService.getScriptCache) {
      const emCache = CacheService.getScriptCache().get(chaveCache);
      if (emCache) {
        return emCache;
      }
    }
  } catch (eCache) {
    console.log("Aviso: CacheService indisponível para leitura da logo.");
  }

  try {
    const arquivoLogo = DriveApp.getFileById(cfg.ID_LOGO);
    const maxBytes = Number(cfg.TAMANHO_MAX_LOGO_BYTES) || 512000;
    const tamanhoArquivo = typeof arquivoLogo.getSize === "function" ? arquivoLogo.getSize() : 0;

    if (tamanhoArquivo > maxBytes) {
      console.log(
        `Aviso: Logo excede o tamanho máximo permitido (${formatarTamanhoArquivo(tamanhoArquivo)} > ${formatarTamanhoArquivo(maxBytes)}). Usando cabeçalho textual.`
      );
      return "";
    }

    const imagemBlob = arquivoLogo.getBlob();
    const bytes = imagemBlob.getBytes();
    if (bytes && bytes.length > maxBytes) {
      console.log(
        `Aviso: Blob da logo excede o tamanho máximo (${formatarTamanhoArquivo(bytes.length)} > ${formatarTamanhoArquivo(maxBytes)}). Usando cabeçalho textual.`
      );
      return "";
    }

    const base64 = Utilities.base64Encode(bytes);
    const dataUrl = `data:${imagemBlob.getContentType()};base64,${base64}`;

    // CacheService tem limite de 100 KB por chave
    if (dataUrl.length < 95000 && typeof CacheService !== "undefined" && CacheService.getScriptCache) {
      try {
        CacheService.getScriptCache().put(chaveCache, dataUrl, 21600);
      } catch (ePut) {
        console.log("Aviso: Não foi possível armazenar logo em cache.");
      }
    }

    return dataUrl;
  } catch (e) {
    console.log("Aviso: Logo não encontrada ou inacessível. " + e.toString());
    return "";
  }
}


// =====================================================================
//  E-MAIL PARA O ESCRITÓRIO
// =====================================================================
function enviarEmailNotificacao(dados, cfg) {
  const destinatariosValidos = normalizarListaEmails(dados.destinatario);
  if (!estaConfigurado(dados.destinatario) || !destinatariosValidos) {
    throw new Error(`EMAIL_DESTINO não configurado ou inválido: "${dados.destinatario}"`);
  }

  const saudacao = (cfg.SAUDACAO_EQUIPE && String(cfg.SAUDACAO_EQUIPE).trim())
    ? String(cfg.SAUDACAO_EQUIPE).trim()
    : "Olá, equipe.";

  const tagStatus = dados.falhasArquivos && dados.falhasArquivos.length > 0 ? "[SISTEMA - PARCIAL]" : "[SISTEMA]";
  const assunto = `${tagStatus} Novo Envio: ${dados.empresa} - ${dados.mes}/${dados.ano} (${dados.protocoloId})`;

  const listaTexto = dados.arquivos
    .map((arq, i) => `  ${i + 1}. ${arq.nomeOriginal} (${arq.tamanhoFormatado})`)
    .join("\n");

  const blocoFalhasTexto = (dados.falhasArquivos && dados.falhasArquivos.length > 0)
    ? `\nATENÇÃO - ARQUIVOS COM FALHA (${dados.falhasArquivos.length}):\n` +
      dados.falhasArquivos.map(f => `  - ID ${f.id}: ${f.erro}`).join("\n") + "\n"
    : "";

  const corpoTexto =
    `${saudacao}\n\n` +
    `Um novo pacote de documentos foi recebido e organizado automaticamente.\n\n` +
    `PROTOCOLO: ${dados.protocoloId}\n` +
    `EMPRESA: ${dados.empresa}\n` +
    (dados.cnpj ? `CNPJ: ${dados.cnpj}\n` : "") +
    `REFERÊNCIA: ${dados.mes}/${dados.ano}\n` +
    `DATA: ${dados.dataHora}\n` +
    (dados.emailCliente ? `E-MAIL CLIENTE: ${dados.emailCliente}\n` : "") +
    (dados.observacoesCliente ? `OBSERVAÇÕES DO CLIENTE: ${dados.observacoesCliente}\n` : "") +
    `ARQUIVOS (${dados.arquivos.length} - ${dados.tamanhoTotalFormatado}):\n${listaTexto}\n` +
    `${blocoFalhasTexto}\n` +
    `Pasta no Google Drive: ${dados.linkPasta}\n` +
    `Protocolo em PDF: ${dados.linkProtocolo}\n\n` +
    `Sistema Automatizado - ${cfg.NOME_REMETENTE}\n` +
    `Desenvolvido por: Rodrigo Mateus Silva`;

  const listaHtml = dados.arquivos
    .map(arq => `<li style="margin-bottom: 4px;">${escaparHtml(arq.nomeOriginal)} <span style="color:#666;">(${escaparHtml(arq.tamanhoFormatado)})</span></li>`)
    .join("");

  const blocoObsHtml = dados.observacoesCliente
    ? `<div style="background:#f3f4f6;border-left:4px solid #6b7280;padding:10px 14px;margin:14px 0;">
         <strong>Observações do cliente:</strong> ${escaparHtml(dados.observacoesCliente)}
       </div>`
    : "";

  const blocoFalhasHtml = (dados.falhasArquivos && dados.falhasArquivos.length > 0)
    ? `<div style="background:#fff3cd;border-left:4px solid #f59e0b;padding:12px;margin:16px 0;">
         <strong>Atenção:</strong> ${dados.falhasArquivos.length} arquivo(s) falharam ao processar:
         <ul>${dados.falhasArquivos.map(f => `<li>ID ${escaparHtml(f.id)}: ${escaparHtml(f.erro)}</li>`).join("")}</ul>
       </div>`
    : "";

  const corpoHtml = `
    <div style="font-family: Arial, sans-serif; color: #222; max-width: 640px;">
      <div style="background: #1a1a1a; color: #d4af37; padding: 16px 20px; border-bottom: 3px solid #d4af37;">
        <h2 style="margin: 0; font-size: 18px;">Novo Envio de Documentos</h2>
        <div style="font-size: 12px; color: #e5e5e5; margin-top: 4px;">Protocolo ${escaparHtml(dados.protocoloId)}</div>
      </div>
      <div style="padding: 20px; border: 1px solid #e5e5e5; border-top: none;">
        <p>${escaparHtml(saudacao)}</p>
        <p>Um novo pacote de documentos foi recebido e organizado automaticamente:</p>
        <div style="background: #f7f7f7; border-left: 4px solid #d4af37; padding: 12px 16px; margin: 16px 0; line-height: 1.7;">
          <strong>Empresa:</strong> ${escaparHtml(dados.empresa)}<br>
          ${dados.cnpj ? `<strong>CNPJ:</strong> ${escaparHtml(dados.cnpj)}<br>` : ""}
          <strong>Referência:</strong> ${escaparHtml(dados.mes)} / ${escaparHtml(dados.ano)}<br>
          <strong>Data/Hora:</strong> ${escaparHtml(dados.dataHora)}<br>
          ${dados.emailCliente ? `<strong>E-mail do Cliente:</strong> ${escaparHtml(dados.emailCliente)}<br>` : ""}
          <strong>Total:</strong> ${dados.arquivos.length} arquivo(s) (${escaparHtml(dados.tamanhoTotalFormatado)})
        </div>
        ${blocoObsHtml}
        <p style="margin-bottom: 6px;"><strong>Documentos recebidos:</strong></p>
        <ol style="margin-top: 0; padding-left: 20px;">${listaHtml}</ol>
        ${blocoFalhasHtml}
        <p style="margin-top: 20px;">
          <a href="${escaparHtml(dados.linkPasta)}" style="display:inline-block;background:#1a1a1a;color:#d4af37;text-decoration:none;padding:10px 16px;font-weight:bold;margin-right:8px;">Abrir Pasta no Drive</a>
          <a href="${escaparHtml(dados.linkProtocolo)}" style="display:inline-block;background:#d4af37;color:#1a1a1a;text-decoration:none;padding:10px 16px;font-weight:bold;">Abrir Protocolo PDF</a>
        </p>
        <hr style="border:0;border-top:1px solid #e5e5e5;margin:24px 0 12px;">
        <p style="font-size: 11px; color: #666; margin: 0;">
          Sistema Automatizado - ${escaparHtml(cfg.NOME_REMETENTE)} | Desenvolvido por: Rodrigo Mateus Silva
        </p>
      </div>
    </div>
  `;

  const opcoesEmail = {
    to: destinatariosValidos,
    subject: assunto,
    body: corpoTexto,
    htmlBody: corpoHtml,
    name: cfg.NOME_REMETENTE
  };

  if (estaConfigurado(dados.copia)) {
    const ccValido = normalizarListaEmails(dados.copia);
    if (ccValido) {
      opcoesEmail.cc = ccValido;
    } else {
      console.log(`Aviso: EMAIL_COPIA inválido e ignorado: "${dados.copia}"`);
    }
  }

  MailApp.sendEmail(opcoesEmail);
}


// =====================================================================
//  E-MAIL DE CONFIRMAÇÃO PARA O CLIENTE
// =====================================================================
function enviarConfirmacaoCliente(dados, cfg) {
  const assunto = `Confirmação de recebimento - ${dados.mes}/${dados.ano} (${dados.protocoloId})`;

  const listaTexto = dados.arquivos
    .map((arq, i) => `  ${i + 1}. ${arq.nomeOriginal}`)
    .join("\n");

  const corpoTexto =
    `Olá!\n\n` +
    `Confirmamos o recebimento dos seus documentos referentes a ${dados.mes}/${dados.ano}.\n\n` +
    `PROTOCOLO: ${dados.protocoloId}\n` +
    `EMPRESA: ${dados.empresa}\n` +
    (dados.cnpj ? `CNPJ: ${dados.cnpj}\n` : "") +
    `DATA DO ENVIO: ${dados.dataHora}\n` +
    `DOCUMENTOS RECEBIDOS (${dados.arquivos.length}):\n${listaTexto}\n\n` +
    (dados.anexoProtocolo ? `O comprovante de protocolo em PDF segue anexado a este e-mail.\n\n` : "") +
    `Seus arquivos foram recebidos e organizados com sucesso. ` +
    `Caso precise de algo, é só responder a este e-mail.\n\n` +
    `Atenciosamente,\n` +
    `${cfg.NOME_REMETENTE}`;

  const listaHtml = dados.arquivos
    .map(arq => `<li style="margin-bottom: 4px;">${escaparHtml(arq.nomeOriginal)}</li>`)
    .join("");

  const corpoHtml = `
    <div style="font-family: Arial, sans-serif; color: #222; max-width: 640px;">
      <div style="background: #1a1a1a; color: #d4af37; padding: 16px 20px; border-bottom: 3px solid #d4af37;">
        <h2 style="margin: 0; font-size: 18px;">${escaparHtml(cfg.NOME_REMETENTE)}</h2>
        <div style="font-size: 12px; color: #e5e5e5; margin-top: 4px;">Confirmação de Recebimento de Documentos</div>
      </div>
      <div style="padding: 20px; border: 1px solid #e5e5e5; border-top: none;">
        <p>Olá!</p>
        <p>Confirmamos o recebimento dos seus documentos referentes a <strong>${escaparHtml(dados.mes)}/${escaparHtml(dados.ano)}</strong>.</p>
        <div style="background: #f7f7f7; border-left: 4px solid #d4af37; padding: 12px 16px; margin: 16px 0; line-height: 1.7;">
          <strong>Protocolo:</strong> ${escaparHtml(dados.protocoloId)}<br>
          <strong>Empresa:</strong> ${escaparHtml(dados.empresa)}<br>
          ${dados.cnpj ? `<strong>CNPJ:</strong> ${escaparHtml(dados.cnpj)}<br>` : ""}
          <strong>Data/Hora do Envio:</strong> ${escaparHtml(dados.dataHora)}<br>
          <strong>Total de Arquivos:</strong> ${dados.arquivos.length}
        </div>
        <p style="margin-bottom: 6px;"><strong>Documentos recebidos:</strong></p>
        <ol style="margin-top: 0; padding-left: 20px;">${listaHtml}</ol>
        ${dados.anexoProtocolo ? `<p>O comprovante de protocolo em PDF segue anexado a este e-mail para sua conferência.</p>` : ""}
        <p>Caso precise de qualquer suporte, basta responder a este e-mail.</p>
        <p style="margin-bottom: 0;">Atenciosamente,<br><strong>${escaparHtml(cfg.NOME_REMETENTE)}</strong></p>
      </div>
    </div>
  `;

  const opcoesEmail = {
    to: dados.emailCliente,
    subject: assunto,
    body: corpoTexto,
    htmlBody: corpoHtml,
    name: cfg.NOME_REMETENTE
  };

  if (estaConfigurado(cfg.EMAIL_RESPOSTA) && validarEmail(cfg.EMAIL_RESPOSTA)) {
    opcoesEmail.replyTo = cfg.EMAIL_RESPOSTA;
  }

  if (dados.anexoProtocolo) {
    opcoesEmail.attachments = [dados.anexoProtocolo];
  }

  MailApp.sendEmail(opcoesEmail);
}


// =====================================================================
//  NOTIFICAÇÃO OPCIONAL VIA WEBHOOK (Google Chat / Slack / Teams)
// =====================================================================
function enviarNotificacaoWebhook(dados, cfg) {
  const url = String(cfg.WEBHOOK_URL || "").trim();
  if (!/^https:\/\//i.test(url)) {
    throw new Error("WEBHOOK_URL deve começar com https://");
  }
  if (typeof UrlFetchApp === "undefined" || typeof UrlFetchApp.fetch !== "function") {
    throw new Error("UrlFetchApp indisponível neste ambiente.");
  }

  const texto =
    `[${dados.status}] Novo envio de documentos - ${dados.empresa}` +
    (dados.cnpj ? ` (${dados.cnpj})` : "") +
    `\nCompetência: ${dados.mes}/${dados.ano}` +
    `\nProtocolo: ${dados.protocoloId}` +
    `\nArquivos: ${dados.qtdArquivos} (${dados.tamanhoTotalFormatado})` +
    (dados.observacoesCliente ? `\nObs.: ${dados.observacoesCliente}` : "") +
    `\nPasta: ${dados.linkPasta}` +
    `\nProtocolo PDF: ${dados.linkProtocolo}`;

  const payload = {
    text: texto,
    protocoloId: dados.protocoloId,
    empresa: dados.empresa,
    cnpj: dados.cnpj || "",
    mes: dados.mes,
    ano: dados.ano,
    status: dados.status,
    qtdArquivos: dados.qtdArquivos,
    tamanhoTotal: dados.tamanhoTotalFormatado,
    linkPasta: dados.linkPasta,
    linkProtocolo: dados.linkProtocolo
  };

  const resp = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  if (resp && typeof resp.getResponseCode === "function") {
    const code = resp.getResponseCode();
    if (code >= 400) {
      throw new Error(`Webhook retornou HTTP ${code}`);
    }
  }
}


// =====================================================================
//  ALERTA AUTOMÁTICO DE ERRO PARA O ADMINISTRADOR
// =====================================================================
function enviarAlertaErro(error, contexto, cfg) {
  const destinoBruto = estaConfigurado(cfg.EMAIL_ALERTA_ERRO)
    ? cfg.EMAIL_ALERTA_ERRO
    : cfg.EMAIL_DESTINO;

  const destinoValido = normalizarListaEmails(destinoBruto);
  if (!estaConfigurado(destinoBruto) || !destinoValido) {
    console.error("Aviso: E-mail de alerta não configurado/inválido; alerta não enviado.");
    return;
  }

  try {
    const dataHora = Utilities.formatDate(new Date(), cfg.FUSO_HORARIO, "dd/MM/yyyy HH:mm:ss");
    const mensagemErro = error && error.stack ? error.stack : String(error);

    MailApp.sendEmail({
      to: destinoValido,
      subject: `[ERRO] Portal de Documentos - ${cfg.NOME_REMETENTE}`,
      body:
        `Houve uma falha ao processar um envio recebido no portal.\n\n` +
        `DATA/HORA: ${dataHora}\n` +
        `PROTOCOLO: ${contexto.protocoloId || "N/A"}\n` +
        `EMPRESA: ${contexto.empresa}\n` +
        (contexto.cnpj ? `CNPJ: ${contexto.cnpj}\n` : "") +
        `REFERÊNCIA: ${contexto.mes}/${contexto.ano}\n` +
        `E-MAIL CLIENTE: ${contexto.emailCliente || "Não informado"}\n\n` +
        `DETALHE TÉCNICO DO ERRO:\n${mensagemErro}\n\n` +
        `Verifique o envio manualmente no Google Drive e o log de execuções do Apps Script.`,
      name: cfg.NOME_REMETENTE
    });
  } catch (e2) {
    console.error("Falha também ao enviar o alerta de erro: " + e2.toString());
  }
}


// =====================================================================
//  REGISTRA O ENVIO NA PLANILHA DE LOG (com retry, estilos e RichText)
// =====================================================================
function registrarLog(registro, cfg) {
  if (!estaConfigurado(cfg.ID_PLANILHA_LOG)) {
    console.log("Aviso: ID da planilha de log não configurado. Registro ignorado.");
    return false;
  }

  try {
    return executarComRetry(() => {
      const planilha = SpreadsheetApp.openById(cfg.ID_PLANILHA_LOG);
      let aba = planilha.getSheetByName(cfg.NOME_ABA_LOG);

      if (!aba) {
        aba = planilha.insertSheet(cfg.NOME_ABA_LOG);
      }

      if (aba.getLastRow() === 0) {
        const cabecalho = [
          "Protocolo",
          "Data/Hora",
          "Empresa",
          "Mês",
          "Ano",
          "E-mail Cliente",
          "Qtd. Arquivos",
          "Tamanho Total",
          "Status",
          "Link da Pasta",
          "Link do Protocolo",
          "Observações"
        ];
        aba.appendRow(cabecalho);

        // Formatação visual corporativa do cabeçalho + formatação condicional da coluna Status
        try {
          const rangeCabecalho = aba.getRange(1, 1, 1, cabecalho.length);
          rangeCabecalho.setFontWeight("bold");
          rangeCabecalho.setBackground("#1a1a1a");
          rangeCabecalho.setFontColor("#d4af37");
          if (typeof aba.setFrozenRows === "function") {
            aba.setFrozenRows(1);
          }
          aplicarFormatacaoCondicionalStatus(aba);
          if (typeof aba.autoResizeColumns === "function") {
            aba.autoResizeColumns(1, cabecalho.length);
          }
        } catch (erroEstilo) {
          console.log("Aviso: Não foi possível estilizar cabeçalho da planilha: " + erroEstilo.toString());
        }
      }

      const dataHora = Utilities.formatDate(new Date(), cfg.FUSO_HORARIO, "dd/MM/yyyy HH:mm:ss");
      aba.appendRow([
        sanitizarCelulaPlanilha(registro.protocoloId),
        dataHora,
        sanitizarCelulaPlanilha(registro.empresa),
        sanitizarCelulaPlanilha(registro.mes),
        sanitizarCelulaPlanilha(registro.ano),
        sanitizarCelulaPlanilha(registro.emailCliente),
        registro.qtdArquivos,
        sanitizarCelulaPlanilha(registro.tamanhoTotal),
        sanitizarCelulaPlanilha(registro.status),
        sanitizarCelulaPlanilha(registro.linkPasta),
        sanitizarCelulaPlanilha(registro.linkProtocolo),
        sanitizarCelulaPlanilha(registro.observacoes)
      ]);

      // Aplica links clicáveis RichText sem perder compatibilidade ou abrir brecha de Formula Injection
      if (cfg.USAR_HYPERLINK_PLANILHA) {
        aplicarLinksRichText(aba, aba.getLastRow(), registro.linkPasta, registro.linkProtocolo);
      }

      return true;
    }, cfg);
  } catch (e) {
    console.error("Falha ao registrar log: " + e.toString());
    return false;
  }
}

function aplicarFormatacaoCondicionalStatus(aba) {
  if (
    typeof SpreadsheetApp === "undefined" ||
    typeof SpreadsheetApp.newConditionalFormatRule !== "function" ||
    typeof aba.setConditionalFormatRules !== "function"
  ) {
    return;
  }

  const rangeStatus = aba.getRange(2, 9, 1000, 1);
  const definicoes = [
    { valor: "OK", bg: "#d1fae5", fg: "#065f46" },
    { valor: "PARCIAL", bg: "#fef3c7", fg: "#92400e" },
    { valor: "ERRO", bg: "#fee2e2", fg: "#991b1b" },
    { valor: "SEM_ARQUIVOS", bg: "#f3f4f6", fg: "#374151" }
  ];

  const regras = definicoes.map(def =>
    SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo(def.valor)
      .setBackground(def.bg)
      .setFontColor(def.fg)
      .setRanges([rangeStatus])
      .build()
  );

  aba.setConditionalFormatRules(regras);
}

function aplicarLinksRichText(aba, linha, urlPasta, urlProtocolo) {
  if (
    typeof SpreadsheetApp === "undefined" ||
    typeof SpreadsheetApp.newRichTextValue !== "function"
  ) {
    return;
  }

  try {
    if (urlPasta && /^https:\/\//i.test(urlPasta)) {
      const celulaPasta = aba.getRange(linha, 10, 1, 1);
      if (celulaPasta && typeof celulaPasta.setRichTextValue === "function") {
        const rtPasta = SpreadsheetApp.newRichTextValue()
          .setText("Abrir Pasta")
          .setLinkUrl(urlPasta)
          .build();
        celulaPasta.setRichTextValue(rtPasta);
      }
    }
    if (urlProtocolo && /^https:\/\//i.test(urlProtocolo)) {
      const celulaProt = aba.getRange(linha, 11, 1, 1);
      if (celulaProt && typeof celulaProt.setRichTextValue === "function") {
        const rtProt = SpreadsheetApp.newRichTextValue()
          .setText("Abrir Protocolo")
          .setLinkUrl(urlProtocolo)
          .build();
        celulaProt.setRichTextValue(rtProt);
      }
    }
  } catch (e) {
    console.log("Aviso: Não foi possível aplicar RichText nos links da planilha: " + e.toString());
  }
}


// =====================================================================
//  UTILITÁRIOS OPERACIONAIS (execute manualmente ou por gatilho)
// =====================================================================

/**
 * Instala o gatilho "Ao enviar formulário" de forma idempotente (não cria duplicados).
 */
function instalarTrigger() {
  if (typeof ScriptApp === "undefined" || typeof ScriptApp.getProjectTriggers !== "function") {
    throw new Error("ScriptApp indisponível neste ambiente.");
  }

  const existentes = ScriptApp.getProjectTriggers() || [];
  const jaExiste = existentes.some(t =>
    typeof t.getHandlerFunction === "function" && t.getHandlerFunction() === "aoEnviarFormulario"
  );

  if (jaExiste) {
    console.log("Gatilho 'aoEnviarFormulario' já está instalado.");
    return { criado: false, jaExistia: true, mensagem: "Gatilho já estava instalado." };
  }

  if (typeof FormApp === "undefined" || typeof FormApp.getActiveForm !== "function") {
    throw new Error("FormApp.getActiveForm() indisponível. Vincule o script a um Google Form.");
  }

  const form = FormApp.getActiveForm();
  if (!form) {
    throw new Error("Nenhum Google Form ativo encontrado vinculado a este projeto.");
  }

  ScriptApp.newTrigger("aoEnviarFormulario")
    .forForm(form)
    .onFormSubmit()
    .create();

  console.log("Gatilho 'aoEnviarFormulario' instalado com sucesso.");
  return { criado: true, jaExistia: false, mensagem: "Gatilho instalado com sucesso." };
}

/**
 * Reprocessa manualmente uma resposta específica do formulário pelo responseId,
 * ignorando o bloqueio de idempotência (útil para recuperar envios com ERRO ou PARCIAL).
 */
function reprocessarRespostaPorId(responseId) {
  if (!responseId || !String(responseId).trim()) {
    throw new Error("Informe um responseId válido para reprocessamento.");
  }
  if (typeof FormApp === "undefined" || typeof FormApp.getActiveForm !== "function") {
    throw new Error("FormApp.getActiveForm() indisponível.");
  }

  const form = FormApp.getActiveForm();
  if (!form) {
    throw new Error("Nenhum formulário ativo encontrado.");
  }

  const resposta = form.getResponse(String(responseId).trim());
  if (!resposta) {
    throw new Error(`Resposta não encontrada no formulário para o ID: ${responseId}`);
  }

  return processarEventoFormulario({ response: resposta }, { ignorarIdempotencia: true });
}

/**
 * Reprocessa manualmente a última resposta registrada no Google Form ativo.
 */
function reprocessarUltimaResposta() {
  if (typeof FormApp === "undefined" || typeof FormApp.getActiveForm !== "function") {
    throw new Error("FormApp.getActiveForm() indisponível.");
  }

  const form = FormApp.getActiveForm();
  if (!form) {
    throw new Error("Nenhum formulário ativo encontrado.");
  }

  const respostas = form.getResponses() || [];
  if (respostas.length === 0) {
    throw new Error("O formulário ainda não possui respostas registradas.");
  }

  const ultima = respostas[respostas.length - 1];
  return processarEventoFormulario({ response: ultima }, { ignorarIdempotencia: true });
}

/**
 * Gera e envia por e-mail um relatório de pendências documentais cruzando a aba
 * `Clientes` (coluna A = Empresa, B = E-mail opcional, C = Ativo SIM/NAO opcional)
 * com os envios `OK`/`PARCIAL` da aba `Registros` para a competência informada.
 * Pode ser executado manualmente ou agendado em um gatilho semanal/mensal.
 */
function enviarRelatorioPendencias(mesAlvo, anoAlvo) {
  const cfg = obterConfiguracao();

  if (!estaConfigurado(cfg.ID_PLANILHA_LOG)) {
    throw new Error("ID_PLANILHA_LOG não configurado para gerar relatório de pendências.");
  }
  const destinatarios = normalizarListaEmails(cfg.EMAIL_DESTINO);
  if (!estaConfigurado(cfg.EMAIL_DESTINO) || !destinatarios) {
    throw new Error("EMAIL_DESTINO não configurado ou inválido.");
  }

  const agora = new Date();
  const mesPadrao = Utilities.formatDate(agora, cfg.FUSO_HORARIO, "MM");
  const anoPadrao = Utilities.formatDate(agora, cfg.FUSO_HORARIO, "yyyy");
  const mesNorm = normalizarMes(mesAlvo || mesPadrao, cfg.PADRONIZAR_MES_NUMERICO);
  const anoNorm = normalizarAno(anoAlvo || anoPadrao);

  const planilha = executarComRetry(() => SpreadsheetApp.openById(cfg.ID_PLANILHA_LOG), cfg);
  const abaClientes = planilha.getSheetByName(cfg.NOME_ABA_CLIENTES);
  if (!abaClientes) {
    throw new Error(
      `Aba "${cfg.NOME_ABA_CLIENTES}" não encontrada na planilha. Crie-a com o nome das empresas na coluna A.`
    );
  }

  const linhasClientes = lerValoresAba(abaClientes);
  const clientesAtivos = [];
  for (let i = 1; i < linhasClientes.length; i++) {
    const linha = linhasClientes[i] || [];
    const nomeBruto = String(linha[0] || "").trim();
    if (!nomeBruto) continue;

    const flagAtivo = normalizar(linha[2] || "SIM");
    if (flagAtivo === "NAO" || flagAtivo === "INATIVO" || flagAtivo === "FALSE" || flagAtivo === "0") {
      continue;
    }

    clientesAtivos.push({
      nome: nomeBruto,
      chave: sanitizarNomeArquivo(normalizar(nomeBruto)),
      email: String(linha[1] || "").trim()
    });
  }

  const abaLog = planilha.getSheetByName(cfg.NOME_ABA_LOG);
  const linhasLog = abaLog ? lerValoresAba(abaLog) : [];
  const empresasEntregues = new Set();

  for (let i = 1; i < linhasLog.length; i++) {
    const linha = linhasLog[i] || [];
    const empresaLog = sanitizarNomeArquivo(normalizar(String(linha[2] || "").replace(/^'/, "")));
    const mesLog = normalizarMes(String(linha[3] || ""), cfg.PADRONIZAR_MES_NUMERICO);
    const anoLog = normalizarAno(String(linha[4] || ""));
    const statusLog = normalizar(String(linha[8] || ""));

    if (
      empresaLog &&
      mesLog === mesNorm &&
      anoLog === anoNorm &&
      (statusLog === "OK" || statusLog === "PARCIAL")
    ) {
      empresasEntregues.add(empresaLog);
    }
  }

  const entregues = [];
  const pendentes = [];
  clientesAtivos.forEach(cli => {
    if (empresasEntregues.has(cli.chave)) {
      entregues.push(cli);
    } else {
      pendentes.push(cli);
    }
  });

  const competencia = `${mesNorm}/${anoNorm}`;
  const listaPendentesTexto = pendentes.length > 0
    ? pendentes.map((c, idx) => `  ${idx + 1}. ${c.nome}${c.email ? ` (${c.email})` : ""}`).join("\n")
    : "  Nenhum cliente pendente!";

  const listaEntreguesTexto = entregues.length > 0
    ? entregues.map((c, idx) => `  ${idx + 1}. ${c.nome}`).join("\n")
    : "  Nenhuma entrega registrada ainda.";

  const corpoTexto =
    `Relatório de Pendências Documentais - ${competencia}\n\n` +
    `Total de clientes ativos: ${clientesAtivos.length}\n` +
    `Entregues: ${entregues.length}\n` +
    `Pendentes: ${pendentes.length}\n\n` +
    `PENDENTES:\n${listaPendentesTexto}\n\n` +
    `ENTREGUES:\n${listaEntreguesTexto}\n\n` +
    `Sistema Automatizado - ${cfg.NOME_REMETENTE}`;

  const listaPendentesHtml = pendentes.length > 0
    ? `<ol style="margin-top:0;padding-left:20px;">${pendentes.map(c =>
        `<li>${escaparHtml(c.nome)}${c.email ? ` <span style="color:#666;">(${escaparHtml(c.email)})</span>` : ""}</li>`
      ).join("")}</ol>`
    : `<p style="color:#065f46;font-weight:bold;">Todos os clientes ativos já enviaram os documentos!</p>`;

  const listaEntreguesHtml = entregues.length > 0
    ? `<ol style="margin-top:0;padding-left:20px;">${entregues.map(c => `<li>${escaparHtml(c.nome)}</li>`).join("")}</ol>`
    : `<p style="color:#666;">Nenhuma entrega registrada ainda.</p>`;

  const corpoHtml = `
    <div style="font-family: Arial, sans-serif; color: #222; max-width: 640px;">
      <div style="background: #1a1a1a; color: #d4af37; padding: 16px 20px; border-bottom: 3px solid #d4af37;">
        <h2 style="margin: 0; font-size: 18px;">Relatório de Pendências Documentais</h2>
        <div style="font-size: 12px; color: #e5e5e5; margin-top: 4px;">Competência ${escaparHtml(competencia)}</div>
      </div>
      <div style="padding: 20px; border: 1px solid #e5e5e5; border-top: none;">
        <div style="background: #f7f7f7; border-left: 4px solid #d4af37; padding: 12px 16px; margin-bottom: 16px; line-height: 1.7;">
          <strong>Clientes ativos:</strong> ${clientesAtivos.length}<br>
          <strong>Entregues:</strong> ${entregues.length}<br>
          <strong>Pendentes:</strong> ${pendentes.length}
        </div>
        <h3 style="margin-bottom: 6px; color: #991b1b;">Clientes Pendentes (${pendentes.length})</h3>
        ${listaPendentesHtml}
        <h3 style="margin-bottom: 6px; color: #065f46;">Clientes Entregues (${entregues.length})</h3>
        ${listaEntreguesHtml}
      </div>
    </div>
  `;

  MailApp.sendEmail({
    to: destinatarios,
    subject: `[RELATÓRIO] Pendências de Documentos - ${competencia} (${pendentes.length} pendente(s))`,
    body: corpoTexto,
    htmlBody: corpoHtml,
    name: cfg.NOME_REMETENTE
  });

  return {
    competencia: competencia,
    totalClientes: clientesAtivos.length,
    entregues: entregues.map(c => c.nome),
    pendentes: pendentes.map(c => c.nome)
  };
}

function lerValoresAba(aba) {
  if (!aba || aba.getLastRow() === 0) return [];
  if (typeof aba.getDataRange === "function") {
    return aba.getDataRange().getValues() || [];
  }
  return [];
}


// =====================================================================
//  DIAGNÓSTICO DE CONFIGURAÇÃO (execute manualmente no editor Apps Script)
// =====================================================================
function verificarConfiguracao() {
  const cfg = obterConfiguracao();
  const relatorio = {
    emailDestinoValido: estaConfigurado(cfg.EMAIL_DESTINO) && Boolean(normalizarListaEmails(cfg.EMAIL_DESTINO)),
    emailCopiaValido: !estaConfigurado(cfg.EMAIL_COPIA) || Boolean(normalizarListaEmails(cfg.EMAIL_COPIA)),
    logoAcessivel: false,
    pastaRaizAcessivel: !estaConfigurado(cfg.ID_PASTA_RAIZ),
    planilhaLogAcessivel: !estaConfigurado(cfg.ID_PLANILHA_LOG),
    webhookValido: !estaConfigurado(cfg.WEBHOOK_URL) || /^https:\/\//i.test(String(cfg.WEBHOOK_URL).trim()),
    triggerInstalado: null,
    cotaDiariaEmailRestante: null,
    avisos: []
  };

  if (!relatorio.emailDestinoValido) {
    relatorio.avisos.push("EMAIL_DESTINO não está configurado com endereço(s) válido(s).");
  }

  if (!relatorio.emailCopiaValido) {
    relatorio.avisos.push("EMAIL_COPIA contém endereço(s) inválido(s).");
  }

  if (!relatorio.webhookValido) {
    relatorio.avisos.push("WEBHOOK_URL deve iniciar com https://.");
  }

  if (estaConfigurado(cfg.ID_LOGO)) {
    try {
      const arquivoLogo = DriveApp.getFileById(cfg.ID_LOGO);
      arquivoLogo.getName();
      relatorio.logoAcessivel = true;
      const tam = typeof arquivoLogo.getSize === "function" ? arquivoLogo.getSize() : 0;
      if (tam > (Number(cfg.TAMANHO_MAX_LOGO_BYTES) || 512000)) {
        relatorio.avisos.push(
          `ID_LOGO excede TAMANHO_MAX_LOGO_BYTES (${formatarTamanhoArquivo(tam)}). Será usado cabeçalho textual.`
        );
      }
    } catch (e) {
      relatorio.avisos.push("ID_LOGO inacessível no Drive: " + e.message);
    }
  } else {
    relatorio.avisos.push("ID_LOGO não configurado (o PDF usará cabeçalho de texto padrão).");
  }

  if (estaConfigurado(cfg.ID_PASTA_RAIZ)) {
    try {
      DriveApp.getFolderById(cfg.ID_PASTA_RAIZ).getName();
      relatorio.pastaRaizAcessivel = true;
    } catch (e) {
      relatorio.pastaRaizAcessivel = false;
      relatorio.avisos.push("ID_PASTA_RAIZ inacessível no Drive: " + e.message);
    }
  }

  if (estaConfigurado(cfg.ID_PLANILHA_LOG)) {
    try {
      SpreadsheetApp.openById(cfg.ID_PLANILHA_LOG).getName();
      relatorio.planilhaLogAcessivel = true;
    } catch (e) {
      relatorio.planilhaLogAcessivel = false;
      relatorio.avisos.push("ID_PLANILHA_LOG inacessível no Sheets: " + e.message);
    }
  } else {
    relatorio.avisos.push("ID_PLANILHA_LOG não configurado (registro em planilha desativado).");
  }

  try {
    if (typeof ScriptApp !== "undefined" && typeof ScriptApp.getProjectTriggers === "function") {
      const triggers = ScriptApp.getProjectTriggers() || [];
      relatorio.triggerInstalado = triggers.some(t =>
        typeof t.getHandlerFunction === "function" && t.getHandlerFunction() === "aoEnviarFormulario"
      );
      if (!relatorio.triggerInstalado) {
        relatorio.avisos.push("Gatilho 'aoEnviarFormulario' não encontrado. Execute instalarTrigger().");
      }
    }
  } catch (e) {
    relatorio.avisos.push("Não foi possível verificar os gatilhos do projeto.");
  }

  try {
    if (typeof MailApp.getRemainingDailyQuota === "function") {
      relatorio.cotaDiariaEmailRestante = MailApp.getRemainingDailyQuota();
      if (relatorio.cotaDiariaEmailRestante < 10) {
        relatorio.avisos.push(`Cota diária de e-mail baixa (${relatorio.cotaDiariaEmailRestante} restante(s)).`);
      }
    }
  } catch (e) {
    relatorio.avisos.push("Não foi possível consultar a cota diária do MailApp.");
  }

  console.log("Diagnóstico de Configuração:\n" + JSON.stringify(relatorio, null, 2));
  return relatorio;
}


// =====================================================================
//  FUNÇÕES AUXILIARES
// =====================================================================

// Combina CONFIG padrão com overrides completos (texto, booleanos, números e JSON) em PropertiesService
function obterConfiguracao() {
  const cfg = Object.assign({}, CONFIG);
  cfg.MAPA_PERGUNTAS = Object.assign({}, CONFIG.MAPA_PERGUNTAS || {});

  if (!cfg.USAR_SCRIPT_PROPERTIES) {
    return cfg;
  }

  try {
    if (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) {
      const props = PropertiesService.getScriptProperties().getProperties() || {};

      const chavesTexto = [
        "EMAIL_DESTINO",
        "EMAIL_COPIA",
        "EMAIL_ALERTA_ERRO",
        "NOME_REMETENTE",
        "SAUDACAO_EQUIPE",
        "EMAIL_RESPOSTA",
        "ID_LOGO",
        "ID_PASTA_RAIZ",
        "ID_PLANILHA_LOG",
        "NOME_ABA_LOG",
        "NOME_ABA_CLIENTES",
        "FUSO_HORARIO",
        "WEBHOOK_URL"
      ];
      chavesTexto.forEach(chave => {
        if (props[chave] !== undefined && String(props[chave]).trim() !== "") {
          cfg[chave] = String(props[chave]).trim();
        }
      });

      const chavesBooleanas = [
        "PADRONIZAR_MES_NUMERICO",
        "ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE",
        "REGISTRAR_ENVIO_SEM_ARQUIVOS",
        "USAR_HYPERLINK_PLANILHA",
        "IDEMPOTENCIA_PERSISTENTE"
      ];
      chavesBooleanas.forEach(chave => {
        if (props[chave] !== undefined && String(props[chave]).trim() !== "") {
          const parsed = parsearBooleano(props[chave]);
          if (parsed !== null) {
            cfg[chave] = parsed;
          }
        }
      });

      const chavesNumericas = [
        "TIMEOUT_LOCK_MS",
        "MAX_TENTATIVAS_RETRY",
        "DELAY_RETRY_MS",
        "TAMANHO_MAX_LOGO_BYTES",
        "TAMANHO_MAX_NOME_ARQUIVO"
      ];
      chavesNumericas.forEach(chave => {
        if (props[chave] !== undefined && String(props[chave]).trim() !== "") {
          const num = Number(String(props[chave]).trim());
          if (isFinite(num) && num >= 0) {
            cfg[chave] = num;
          }
        }
      });

      if (props.MAPA_PERGUNTAS && String(props.MAPA_PERGUNTAS).trim() !== "") {
        try {
          const mapaObj = JSON.parse(String(props.MAPA_PERGUNTAS));
          if (mapaObj && typeof mapaObj === "object" && !Array.isArray(mapaObj)) {
            cfg.MAPA_PERGUNTAS = Object.assign({}, cfg.MAPA_PERGUNTAS, mapaObj);
          }
        } catch (erroMapa) {
          console.log("Aviso: MAPA_PERGUNTAS em ScriptProperties não é um JSON válido.");
        }
      }
    }
  } catch (e) {
    console.log("Aviso: PropertiesService indisponível, usando CONFIG padrão.");
  }

  return cfg;
}

function parsearBooleano(valor) {
  if (typeof valor === "boolean") return valor;
  const norm = normalizar(valor);
  if (norm === "TRUE" || norm === "1" || norm === "SIM") return true;
  if (norm === "FALSE" || norm === "0" || norm === "NAO") return false;
  return null;
}

function estaConfigurado(valor) {
  if (!valor) return false;
  const texto = String(valor).trim();
  if (!texto) return false;
  const upper = texto.toUpperCase();
  return !PLACEHOLDERS_NAO_CONFIGURADOS.some(p => upper.indexOf(p) !== -1);
}

// Idempotência em duas camadas: CacheService (rápido) + PropertiesService (persistente por 30 dias)
function jaProcessado(responseId, cfg) {
  try {
    if (typeof CacheService !== "undefined" && CacheService.getScriptCache) {
      if (CacheService.getScriptCache().get("PROC_" + responseId) === "1") {
        return true;
      }
    }
  } catch (e) {
    console.log("Aviso: CacheService indisponível para verificação de duplicidade.");
  }

  if (cfg && cfg.IDEMPOTENCIA_PERSISTENTE) {
    try {
      const historico = lerHistoricoIdempotencia();
      const agora = Date.now();
      return historico.some(item =>
        item && item.id === responseId && (agora - item.ts) <= TTL_IDEMPOTENCIA_PERSISTENTE_MS
      );
    } catch (e2) {
      console.log("Aviso: PropertiesService indisponível para verificação persistente de duplicidade.");
    }
  }

  return false;
}

function marcarComoProcessado(responseId, cfg) {
  try {
    if (typeof CacheService !== "undefined" && CacheService.getScriptCache) {
      CacheService.getScriptCache().put("PROC_" + responseId, "1", 21600);
    }
  } catch (e) {
    console.log("Aviso: CacheService indisponível para marcar envio processado.");
  }

  if (cfg && cfg.IDEMPOTENCIA_PERSISTENTE) {
    try {
      if (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) {
        const scriptProps = PropertiesService.getScriptProperties();
        if (typeof scriptProps.setProperty === "function") {
          const agora = Date.now();
          const filtrado = lerHistoricoIdempotencia().filter(item =>
            item && item.id && item.id !== responseId && (agora - item.ts) <= TTL_IDEMPOTENCIA_PERSISTENTE_MS
          );
          filtrado.push({ id: responseId, ts: agora });
          const limitado = filtrado.slice(-MAX_ITENS_IDEMPOTENCIA_PERSISTENTE);
          scriptProps.setProperty(CHAVE_PROPRIEDADE_IDEMPOTENCIA, JSON.stringify(limitado));
        }
      }
    } catch (e2) {
      console.log("Aviso: Não foi possível gravar idempotência persistente em PropertiesService.");
    }
  }
}

function lerHistoricoIdempotencia() {
  if (typeof PropertiesService === "undefined" || !PropertiesService.getScriptProperties) {
    return [];
  }
  const scriptProps = PropertiesService.getScriptProperties();
  let bruto = "";
  if (typeof scriptProps.getProperty === "function") {
    bruto = scriptProps.getProperty(CHAVE_PROPRIEDADE_IDEMPOTENCIA) || "";
  } else if (typeof scriptProps.getProperties === "function") {
    const todas = scriptProps.getProperties() || {};
    bruto = todas[CHAVE_PROPRIEDADE_IDEMPOTENCIA] || "";
  }
  if (!bruto) return [];
  const parsed = JSON.parse(bruto);
  return Array.isArray(parsed) ? parsed : [];
}

// Executa operação com retry e backoff exponencial para falhas transitórias
function executarComRetry(operacao, cfg) {
  const maxTentativas = Math.max(1, Number(cfg && cfg.MAX_TENTATIVAS_RETRY) || 3);
  const delayBase = Math.max(0, Number(cfg && cfg.DELAY_RETRY_MS) || 500);
  let ultimoErro = null;

  for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
    try {
      return operacao();
    } catch (erro) {
      ultimoErro = erro;
      if (tentativa < maxTentativas && delayBase > 0 && typeof Utilities.sleep === "function") {
        Utilities.sleep(delayBase * Math.pow(2, tentativa - 1));
      }
    }
  }

  throw ultimoErro;
}

// Cria a pasta se não existir, ou devolve a já existente
function getOrCreateFolder(parentFolder, folderName) {
  const nomeSeguro = sanitizarNomeArquivo(folderName) || "SEM_NOME";
  const folders = parentFolder.getFoldersByName(nomeSeguro);
  return folders.hasNext() ? folders.next() : parentFolder.createFolder(nomeSeguro);
}

// Padroniza o texto: maiúsculas, sem acento, sem espaços duplicados
function normalizar(texto) {
  if (texto === null || texto === undefined) return "";
  return String(texto)
    .trim()
    .toUpperCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

// Remove caracteres problemáticos/controle para Drive Desktop e ZIP (Windows e macOS)
function sanitizarNomeArquivo(texto) {
  if (texto === null || texto === undefined) return "";
  let limpo = String(texto)
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");

  if (limpo && NOMES_RESERVADOS_WINDOWS.test(limpo)) {
    limpo = "_" + limpo;
  }

  return limpo;
}

// Limita comprimento de nome de arquivo preservando a extensão original
function truncarNomeArquivo(nome, maxComprimento) {
  const texto = String(nome || "");
  const limite = Number(maxComprimento);
  if (!isFinite(limite) || limite <= 0 || texto.length <= limite) {
    return texto;
  }

  const ultimoPonto = texto.lastIndexOf(".");
  const temExtensaoCurta = ultimoPonto > 0 && (texto.length - ultimoPonto) <= 15 && ultimoPonto < texto.length - 1;
  if (temExtensaoCurta) {
    const ext = texto.slice(ultimoPonto);
    const limiteBase = Math.max(1, limite - ext.length);
    return texto.slice(0, limiteBase).replace(/[\s.\-]+$/, "") + ext;
  }

  return texto.slice(0, limite).replace(/[\s.\-]+$/, "");
}

// Padroniza mês de referência ("4", "04", "Abr", "Abril", "04/2026", "2026-04-15", "15/04/2026", etc.)
function normalizarMes(texto, usarPrefixoNumerico) {
  const norm = normalizar(texto);
  if (!norm) return "";

  let encontrado = null;

  // 1. Data ISO (YYYY-MM ou YYYY-MM-DD) ou data BR completa (DD/MM/YYYY)
  const matchIso = norm.match(/^(?:19|20)\d{2}[\-/](0?[1-9]|1[0-2])(?:[\-/](?:0?[1-9]|[12]\d|3[01]))?$/);
  const matchBrData = norm.match(/^(?:0?[1-9]|[12]\d|3[01])[\-/](0?[1-9]|1[0-2])[\-/](?:19|20)\d{2}$/);
  const matchNum = norm.match(/^(0?[1-9]|1[0-2])(?:\b|[\s\-/])/);

  if (matchIso) {
    encontrado = MAPA_MESES[parseInt(matchIso[1], 10) - 1];
  } else if (matchBrData) {
    encontrado = MAPA_MESES[parseInt(matchBrData[1], 10) - 1];
  } else if (matchNum) {
    encontrado = MAPA_MESES[parseInt(matchNum[1], 10) - 1];
  }

  // 2. Correspondência por nome completo ou abreviação
  if (!encontrado) {
    encontrado = MAPA_MESES.find(m =>
      norm === m.nome ||
      norm === m.abrev ||
      new RegExp(`\\b${m.nome}\\b`).test(norm) ||
      new RegExp(`\\b${m.abrev}\\b`).test(norm)
    ) || null;
  }

  if (encontrado) {
    return usarPrefixoNumerico ? `${encontrado.num} - ${encontrado.nome}` : encontrado.nome;
  }

  return sanitizarNomeArquivo(norm);
}

// Extrai apenas um ano explícito de 4 dígitos (retorna "" se não encontrar)
function extrairAnoExplicito(texto) {
  const norm = normalizar(texto);
  if (!norm) return "";
  const match = norm.match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : "";
}

// Valida e extrai ano com 4 dígitos (ex.: "2026", "Ano 2026" -> "2026")
function normalizarAno(texto) {
  const norm = normalizar(texto);
  if (!norm) return "";
  const anoExplicito = extrairAnoExplicito(norm);
  if (anoExplicito) return anoExplicito;
  return sanitizarNomeArquivo(norm);
}

// Formata CNPJ com 14 dígitos (XX.XXX.XXX/XXXX-XX) ou preserva texto limpo
function formatarCnpj(valor) {
  const texto = String(valor || "").trim();
  if (!texto) return "";
  const digitos = texto.replace(/\D/g, "");
  if (digitos.length === 14) {
    return `${digitos.slice(0, 2)}.${digitos.slice(2, 5)}.${digitos.slice(5, 8)}/${digitos.slice(8, 12)}-${digitos.slice(12)}`;
  }
  return texto.replace(/\s+/g, " ");
}

function limparObservacao(valor) {
  const texto = String(valor || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return texto.length > 500 ? texto.slice(0, 497) + "..." : texto;
}

// Valida sintaxe básica de endereço de e-mail único
function validarEmail(email) {
  if (!email) return false;
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(String(email).trim());
}

// Valida e normaliza lista de e-mails separados por vírgula ou ponto e vírgula
function normalizarListaEmails(lista) {
  if (!lista) return "";
  const partes = String(lista)
    .split(/[,;]+/)
    .map(p => p.trim())
    .filter(Boolean);

  if (partes.length === 0) return "";
  if (!partes.every(validarEmail)) return "";
  return partes.join(", ");
}

// Gera identificador único de protocolo (ex.: AC-20260405-180118-A7K2)
function gerarNumeroProtocolo(data, fusoHorario) {
  const carimbo = Utilities.formatDate(data, fusoHorario, "yyyyMMdd-HHmmss");
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let sufixo = "";
  for (let i = 0; i < 4; i++) {
    sufixo += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `AC-${carimbo}-${sufixo}`;
}

// Formata bytes em unidade legível (B, KB, MB, GB)
function formatarTamanhoArquivo(bytes) {
  const valor = Number(bytes);
  if (!isFinite(valor) || valor <= 0) return "0 B";
  const unidades = ["B", "KB", "MB", "GB"];
  const indice = Math.min(Math.floor(Math.log(valor) / Math.log(1024)), unidades.length - 1);
  const convertido = valor / Math.pow(1024, indice);
  return `${indice === 0 ? Math.round(convertido) : convertido.toFixed(1).replace(".", ",")} ${unidades[indice]}`;
}

// Escapa caracteres HTML para evitar HTML Injection / XSS em PDFs e e-mails
function escaparHtml(texto) {
  if (texto === null || texto === undefined) return "";
  return String(texto)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Protege células de planilha contra Formula Injection (=, +, -, @)
function sanitizarCelulaPlanilha(valor) {
  if (valor === null || valor === undefined) return "";
  const texto = String(valor);
  if (/^[=+\-@\t\r]/.test(texto)) {
    return "'" + texto;
  }
  return texto;
}
