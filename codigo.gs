/**
 * ORGANIZADOR ENTERPRISE 5.0 - ASSESSORIA COELHO
 * Desenvolvimento Técnico: Rodrigo Mateus Silva
 *
 * MELHORIAS DESTA VERSÃO (5.0):
 * - Idempotência contra disparos duplicados do gatilho (CacheService por responseId)
 * - Suporte a múltiplos campos FILE_UPLOAD sem sobrescrever arquivos
 * - Leitura inteligente de e-mail (campo do formulário + coleta nativa do Google Forms)
 * - Correspondência segura de perguntas (evita falsos positivos como "PLANO" -> "ANO")
 * - Padronização cronológica de meses (ex.: "04 - ABRIL") e validação de ano
 * - Sanitização de caracteres inválidos em nomes de pastas/arquivos e resolução de duplicatas
 * - Número único de protocolo em cada envio (evita sobrescrita/ambiguidade no mesmo mês)
 * - Proteção contra HTML Injection (XSS) no PDF/e-mails e Formula Injection na planilha
 * - E-mails em HTML corporativo + texto simples, com anexo do PDF de protocolo para o cliente
 * - Uso unificado de MailApp (menor escopo OAuth, removendo dependência de GmailApp)
 * - Retry com backoff exponencial em operações do Drive e isolamento de falhas parciais
 * - Cache da logo em Base64 + fallback visual elegante quando a logo não está configurada
 * - Registro completo de status (OK, PARCIAL, ERRO) com cabeçalho formatado na planilha
 * - Suporte opcional a ScriptProperties (sobrescreve CONFIG sem expor IDs no código)
 * - Função utilitária verificarConfiguracao() para diagnóstico rápido no editor
 */


// =====================================================================
//  CONFIGURAÇÃO  -  AJUSTE ESTES VALORES ANTES DE USAR
//  (Opcional: qualquer chave pode ser sobrescrita via ScriptProperties)
// =====================================================================
const CONFIG = {
  // E-mail do escritório que recebe a notificação de cada envio
  EMAIL_DESTINO: "seuemail@dominio.com",

  // E-mail para alertas de erro (se vazio, usa EMAIL_DESTINO)
  EMAIL_ALERTA_ERRO: "",

  // Nome exibido como remetente nos e-mails enviados
  NOME_REMETENTE: "Assessoria Coelho",

  // E-mail de resposta (reply-to) exibido ao cliente (opcional)
  EMAIL_RESPOSTA: "",

  // ID da imagem da logo no Google Drive (opcional; se ausente, usa cabeçalho em texto)
  ID_LOGO: "COLOQUE_O_ID_DA_LOGO_AQUI",

  // ID da pasta raiz no Drive (opcional; se vazio, usa a pasta pai do arquivo enviado)
  ID_PASTA_RAIZ: "",

  // ID da planilha que servirá de log/painel de envios (opcional)
  ID_PLANILHA_LOG: "COLOQUE_O_ID_DA_PLANILHA_DE_LOG_AQUI",

  // Nome da aba dentro da planilha de log
  NOME_ABA_LOG: "Registros",

  // Fuso horário usado nas datas e protocolos
  FUSO_HORARIO: "America/Sao_Paulo",

  // Padroniza meses como "01 - JANEIRO" .. "12 - DEZEMBRO" para ordenação cronológica no Drive
  PADRONIZAR_MES_NUMERICO: true,

  // Envia o PDF do protocolo em anexo no e-mail de confirmação para o cliente
  ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE: true,

  // Tempo máximo (ms) aguardando o LockService em envios simultâneos
  TIMEOUT_LOCK_MS: 30000,

  // Quantidade de tentativas e atraso base (ms) em falhas transitórias do Drive
  MAX_TENTATIVAS_RETRY: 3,
  DELAY_RETRY_MS: 500,

  // Permite sobrescrever configurações sensíveis via PropertiesService.getScriptProperties()
  USAR_SCRIPT_PROPERTIES: true
};

const PLACEHOLDERS_NAO_CONFIGURADOS = [
  "COLOQUE_",
  "SEUEMAIL@DOMINIO.COM"
];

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
  const cfg = obterConfiguracao();
  const lock = LockService.getScriptLock();
  let lockAdquirido = false;

  const contextoErro = {
    protocoloId: "",
    empresa: "EMPRESA_DESCONHECIDA",
    mes: "MES_NAO_INFORMADO",
    ano: String(new Date().getFullYear()),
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
    contextoErro.mes = dados.mesReferencia;
    contextoErro.ano = dados.anoReferencia;
    contextoErro.emailCliente = dados.emailCliente;

    // Evita reprocessamento caso o Google Forms dispare o gatilho em duplicidade
    if (dados.responseId && jaProcessado(dados.responseId)) {
      console.log(`Envio duplicado ignorado (responseId: ${dados.responseId}).`);
      return { status: "DUPLICADO", responseId: dados.responseId };
    }

    // Se não veio arquivo, encerra sem erro
    if (dados.idsArquivos.length === 0) {
      console.log("Envio sem arquivos anexados. Nenhum processamento necessário.");
      return { status: "SEM_ARQUIVOS" };
    }

    const agora = new Date();
    const dataHora = Utilities.formatDate(agora, cfg.FUSO_HORARIO, "dd/MM/yyyy 'às' HH:mm:ss");
    const protocoloId = gerarNumeroProtocolo(agora, cfg.FUSO_HORARIO);
    contextoErro.protocoloId = protocoloId;

    // ---- Cria/obtém estrutura de pastas: Raiz / Empresa / Ano / Mês ----
    const pastaRaizDocs = obterPastaRaiz(dados.idsArquivos[0], cfg);
    const pastaEmpresa = getOrCreateFolder(pastaRaizDocs, dados.nomeEmpresa);
    const pastaAno = getOrCreateFolder(pastaEmpresa, dados.anoReferencia);
    const pastaMes = getOrCreateFolder(pastaAno, dados.mesReferencia);

    // ---- Renomeia e move cada arquivo com retry e isolamento de falha ----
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

    // Marca como processado assim que os arquivos foram movidos com sucesso
    if (dados.responseId) {
      marcarComoProcessado(dados.responseId);
    }

    const tamanhoTotalBytes = arquivosProcessados.reduce((acc, arq) => acc + arq.tamanhoBytes, 0);
    const tamanhoTotalFormatado = formatarTamanhoArquivo(tamanhoTotalBytes);

    // ---- Gera protocolo em PDF ----
    const protocolo = gerarProtocoloPDF(
      {
        protocoloId: protocoloId,
        empresa: dados.nomeEmpresa,
        mes: dados.mesReferencia,
        ano: dados.anoReferencia,
        dataHora: dataHora,
        emailCliente: dados.emailCliente,
        arquivos: arquivosProcessados,
        tamanhoTotalFormatado: tamanhoTotalFormatado,
        falhasArquivos: falhasArquivos
      },
      pastaMes,
      cfg
    );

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
          protocoloId: protocoloId,
          empresa: dados.nomeEmpresa,
          mes: dados.mesReferencia,
          ano: dados.anoReferencia,
          dataHora: dataHora,
          emailCliente: dados.emailCliente,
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

    const statusFinal = observacoes.length === 0 ? "OK" : "PARCIAL";

    // ---- Registra no painel/log ----
    registrarLog(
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
        observacoes: observacoes.join(" | ")
      },
      cfg
    );

    return {
      status: statusFinal,
      protocoloId: protocoloId,
      empresa: dados.nomeEmpresa,
      mes: dados.mesReferencia,
      ano: dados.anoReferencia,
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
  let mesReferencia = "MES_NAO_INFORMADO";
  let anoReferencia = String(new Date().getFullYear());
  let emailCliente = "";
  const idsArquivos = [];
  const idsVistos = {};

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

    // 2. E-mail do cliente (verificado antes de "empresa" para não confundir "E-mail da Empresa")
    if (/\bE-?MAIL\b/.test(tituloNorm)) {
      emailCliente = valorTexto.toLowerCase();
      return;
    }

    // 3. Mês e/ou Ano de referência (suporta campos separados ou combinados como "Mês/Ano")
    const ehCampoMes = /\bMES\b/.test(tituloNorm) || /\bCOMPETENCIA\b/.test(tituloNorm);
    const ehCampoAno = /\bANO\b/.test(tituloNorm);

    if (ehCampoMes || ehCampoAno) {
      if (ehCampoMes) {
        const mesLimpo = normalizarMes(valorTexto, cfg.PADRONIZAR_MES_NUMERICO);
        if (mesLimpo) {
          mesReferencia = mesLimpo;
        }
      }
      if (ehCampoAno) {
        const anoLimpo = normalizarAno(valorTexto);
        if (anoLimpo) {
          anoReferencia = anoLimpo;
        }
      }
      return;
    }

    // 4. Nome da empresa (evita falsos positivos como "CNPJ da empresa" ou "Telefone da empresa")
    if (
      tituloNorm.includes("NOME DA SUA EMPRESA") ||
      tituloNorm.includes("NOME DA EMPRESA") ||
      tituloNorm.includes("RAZAO SOCIAL") ||
      tituloNorm.includes("NOME FANTASIA") ||
      /^EMPRESA\b/.test(tituloNorm)
    ) {
      const empresaNormalizada = sanitizarNomeArquivo(normalizar(valorTexto));
      if (empresaNormalizada) {
        nomeEmpresa = empresaNormalizada;
      }
    }
  });

  return {
    responseId: responseId,
    nomeEmpresa: nomeEmpresa,
    mesReferencia: mesReferencia,
    anoReferencia: anoReferencia,
    emailCliente: emailCliente,
    idsArquivos: idsArquivos
  };
}


// =====================================================================
//  ORGANIZAÇÃO DE PASTAS E PROCESSAMENTO DE ARQUIVOS
// =====================================================================
function obterPastaRaiz(primeiroArquivoId, cfg) {
  if (estaConfigurado(cfg.ID_PASTA_RAIZ)) {
    return executarComRetry(() => DriveApp.getFolderById(cfg.ID_PASTA_RAIZ), cfg);
  }

  return executarComRetry(() => {
    const arquivo = DriveApp.getFileById(primeiroArquivoId);
    const parents = arquivo.getParents();
    return parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  }, cfg);
}

function processarArquivos(idsArquivos, empresa, mes, ano, pastaDestino, cfg) {
  const sucessos = [];
  const falhas = [];
  const prefixoBase = `${sanitizarNomeArquivo(empresa)} - ${sanitizarNomeArquivo(mes)} - ${sanitizarNomeArquivo(ano)}`;

  idsArquivos.forEach(id => {
    try {
      const info = executarComRetry(() => {
        const arquivo = DriveApp.getFileById(id);
        const nomeOriginal = arquivo.getName();
        const tamanhoBytes = typeof arquivo.getSize === "function" ? arquivo.getSize() : 0;
        const nomeOriginalSeguro = sanitizarNomeArquivo(nomeOriginal) || `arquivo_${id}`;

        const nomeDesejado = nomeOriginalSeguro.toUpperCase().startsWith(prefixoBase.toUpperCase() + " - ")
          ? nomeOriginalSeguro
          : `${prefixoBase} - ${nomeOriginalSeguro}`;

        const nomeFinal = gerarNomeArquivoUnico(pastaDestino, nomeDesejado);
        arquivo.setName(nomeFinal);
        arquivo.moveTo(pastaDestino);

        return {
          id: id,
          nomeOriginal: nomeOriginal,
          nomeFinal: nomeFinal,
          tamanhoBytes: tamanhoBytes,
          tamanhoFormatado: formatarTamanhoArquivo(tamanhoBytes),
          url: typeof arquivo.getUrl === "function" ? arquivo.getUrl() : ""
        };
      }, cfg);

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

function gerarNomeArquivoUnico(pastaDestino, nomeDesejado) {
  if (!arquivoExisteNaPasta(pastaDestino, nomeDesejado)) {
    return nomeDesejado;
  }

  const ultimoPonto = nomeDesejado.lastIndexOf(".");
  const temExtensao = ultimoPonto > 0 && ultimoPonto < nomeDesejado.length - 1;
  const base = temExtensao ? nomeDesejado.slice(0, ultimoPonto) : nomeDesejado;
  const extensao = temExtensao ? nomeDesejado.slice(ultimoPonto) : "";

  let contador = 2;
  let candidato = `${base} (${contador})${extensao}`;
  while (arquivoExisteNaPasta(pastaDestino, candidato) && contador < 1000) {
    contador++;
    candidato = `${base} (${contador})${extensao}`;
  }

  return candidato;
}

function arquivoExisteNaPasta(pasta, nomeArquivo) {
  const arquivos = pasta.getFilesByName(nomeArquivo);
  return arquivos.hasNext();
}


// =====================================================================
//  GERA O PROTOCOLO EM PDF
// =====================================================================
function gerarProtocoloPDF(dados, pastaDestino, cfg) {
  const nomeDoc = sanitizarNomeArquivo(
    `PROTOCOLO - ${dados.protocoloId} - ${dados.empresa} - ${dados.mes} ${dados.ano}.pdf`
  );

  // 1. Prepara a logo (com cache em Base64 e fallback visual caso não exista)
  const imgDataUrl = obterLogoDataUrl(cfg);
  const cabecalhoVisualHtml = imgDataUrl
    ? `<div style="text-align: center; margin-bottom: 24px;">
         <img src="${imgDataUrl}" style="max-width: 480px; max-height: 140px; height: auto;" alt="Assessoria Coelho" />
       </div>`
    : `<div style="text-align: center; margin-bottom: 24px; padding: 16px; background-color: #1a1a1a; border-bottom: 4px solid #d4af37;">
         <span style="color: #d4af37; font-size: 22px; font-weight: bold; letter-spacing: 2px;">
           ASSESSORIA COELHO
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

  const linhaEmailCliente = dados.emailCliente
    ? `<strong style="color: #000000;">E-mail do Remetente:</strong> ${escaparHtml(dados.emailCliente)}<br>`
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

      ${avisoParcialHtml}

      <hr style="border: 0; border-top: 1px solid #cccccc; margin-top: 48px; margin-bottom: 16px;">

      <div style="text-align: center;">
        <p style="color: #555555; font-style: italic; font-size: 11px; margin-bottom: 5px;">
          Este é um protocolo gerado automaticamente e serve como comprovante de entrega para a Assessoria Coelho.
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
    const imagemBlob = DriveApp.getFileById(cfg.ID_LOGO).getBlob();
    const base64 = Utilities.base64Encode(imagemBlob.getBytes());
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
  if (!estaConfigurado(dados.destinatario) || !validarEmail(dados.destinatario)) {
    throw new Error(`EMAIL_DESTINO não configurado ou inválido: "${dados.destinatario}"`);
  }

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
    `Olá, Lúcio e equipe.\n\n` +
    `Um novo pacote de documentos foi recebido e organizado automaticamente.\n\n` +
    `PROTOCOLO: ${dados.protocoloId}\n` +
    `EMPRESA: ${dados.empresa}\n` +
    `REFERÊNCIA: ${dados.mes}/${dados.ano}\n` +
    `DATA: ${dados.dataHora}\n` +
    (dados.emailCliente ? `E-MAIL CLIENTE: ${dados.emailCliente}\n` : "") +
    `ARQUIVOS (${dados.arquivos.length} - ${dados.tamanhoTotalFormatado}):\n${listaTexto}\n` +
    `${blocoFalhasTexto}\n` +
    `Pasta no Google Drive: ${dados.linkPasta}\n` +
    `Protocolo em PDF: ${dados.linkProtocolo}\n\n` +
    `Sistema Automatizado - ${cfg.NOME_REMETENTE}\n` +
    `Desenvolvido por: Rodrigo Mateus Silva`;

  const listaHtml = dados.arquivos
    .map(arq => `<li style="margin-bottom: 4px;">${escaparHtml(arq.nomeOriginal)} <span style="color:#666;">(${escaparHtml(arq.tamanhoFormatado)})</span></li>`)
    .join("");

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
        <p>Olá, Lúcio e equipe.</p>
        <p>Um novo pacote de documentos foi recebido e organizado automaticamente:</p>
        <div style="background: #f7f7f7; border-left: 4px solid #d4af37; padding: 12px 16px; margin: 16px 0; line-height: 1.7;">
          <strong>Empresa:</strong> ${escaparHtml(dados.empresa)}<br>
          <strong>Referência:</strong> ${escaparHtml(dados.mes)} / ${escaparHtml(dados.ano)}<br>
          <strong>Data/Hora:</strong> ${escaparHtml(dados.dataHora)}<br>
          ${dados.emailCliente ? `<strong>E-mail do Cliente:</strong> ${escaparHtml(dados.emailCliente)}<br>` : ""}
          <strong>Total:</strong> ${dados.arquivos.length} arquivo(s) (${escaparHtml(dados.tamanhoTotalFormatado)})
        </div>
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

  MailApp.sendEmail({
    to: dados.destinatario,
    subject: assunto,
    body: corpoTexto,
    htmlBody: corpoHtml,
    name: cfg.NOME_REMETENTE
  });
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
//  ALERTA AUTOMÁTICO DE ERRO PARA O ADMINISTRADOR
// =====================================================================
function enviarAlertaErro(error, contexto, cfg) {
  const destinoAlerta = estaConfigurado(cfg.EMAIL_ALERTA_ERRO)
    ? cfg.EMAIL_ALERTA_ERRO
    : cfg.EMAIL_DESTINO;

  if (!estaConfigurado(destinoAlerta) || !validarEmail(destinoAlerta)) {
    console.error("Aviso: E-mail de alerta não configurado/inválido; alerta não enviado.");
    return;
  }

  try {
    const dataHora = Utilities.formatDate(new Date(), cfg.FUSO_HORARIO, "dd/MM/yyyy HH:mm:ss");
    const mensagemErro = error && error.stack ? error.stack : String(error);

    MailApp.sendEmail({
      to: destinoAlerta,
      subject: `[ERRO] Portal de Documentos - ${cfg.NOME_REMETENTE}`,
      body:
        `Houve uma falha ao processar um envio recebido no portal.\n\n` +
        `DATA/HORA: ${dataHora}\n` +
        `PROTOCOLO: ${contexto.protocoloId || "N/A"}\n` +
        `EMPRESA: ${contexto.empresa}\n` +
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
//  REGISTRA O ENVIO NA PLANILHA DE LOG
// =====================================================================
function registrarLog(registro, cfg) {
  if (!estaConfigurado(cfg.ID_PLANILHA_LOG)) {
    console.log("Aviso: ID da planilha de log não configurado. Registro ignorado.");
    return false;
  }

  try {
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

      // Formatação visual corporativa do cabeçalho (tolerante se o ambiente simplificar a API)
      try {
        const rangeCabecalho = aba.getRange(1, 1, 1, cabecalho.length);
        rangeCabecalho.setFontWeight("bold");
        rangeCabecalho.setBackground("#1a1a1a");
        rangeCabecalho.setFontColor("#d4af37");
        if (typeof aba.setFrozenRows === "function") {
          aba.setFrozenRows(1);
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

    return true;
  } catch (e) {
    console.error("Falha ao registrar log: " + e.toString());
    return false;
  }
}


// =====================================================================
//  DIAGNÓSTICO DE CONFIGURAÇÃO (execute manualmente no editor Apps Script)
// =====================================================================
function verificarConfiguracao() {
  const cfg = obterConfiguracao();
  const relatorio = {
    emailDestinoValido: estaConfigurado(cfg.EMAIL_DESTINO) && validarEmail(cfg.EMAIL_DESTINO),
    logoAcessivel: false,
    pastaRaizAcessivel: !estaConfigurado(cfg.ID_PASTA_RAIZ),
    planilhaLogAcessivel: !estaConfigurado(cfg.ID_PLANILHA_LOG),
    cotaDiariaEmailRestante: null,
    avisos: []
  };

  if (!relatorio.emailDestinoValido) {
    relatorio.avisos.push("EMAIL_DESTINO não está configurado com um endereço válido.");
  }

  if (estaConfigurado(cfg.ID_LOGO)) {
    try {
      DriveApp.getFileById(cfg.ID_LOGO).getName();
      relatorio.logoAcessivel = true;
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
    if (typeof MailApp.getRemainingDailyQuota === "function") {
      relatorio.cotaDiariaEmailRestante = MailApp.getRemainingDailyQuota();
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

// Combina CONFIG padrão com overrides opcionais em PropertiesService
function obterConfiguracao() {
  const cfg = Object.assign({}, CONFIG);
  if (!cfg.USAR_SCRIPT_PROPERTIES) {
    return cfg;
  }

  try {
    if (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) {
      const props = PropertiesService.getScriptProperties().getProperties() || {};
      const chavesTexto = [
        "EMAIL_DESTINO",
        "EMAIL_ALERTA_ERRO",
        "NOME_REMETENTE",
        "EMAIL_RESPOSTA",
        "ID_LOGO",
        "ID_PASTA_RAIZ",
        "ID_PLANILHA_LOG",
        "NOME_ABA_LOG",
        "FUSO_HORARIO"
      ];
      chavesTexto.forEach(chave => {
        if (props[chave] !== undefined && String(props[chave]).trim() !== "") {
          cfg[chave] = String(props[chave]).trim();
        }
      });
    }
  } catch (e) {
    console.log("Aviso: PropertiesService indisponível, usando CONFIG padrão.");
  }

  return cfg;
}

function estaConfigurado(valor) {
  if (!valor) return false;
  const texto = String(valor).trim();
  if (!texto) return false;
  const upper = texto.toUpperCase();
  return !PLACEHOLDERS_NAO_CONFIGURADOS.some(p => upper.indexOf(p) !== -1);
}

// Idempotência: evita reprocessamento do mesmo envio em gatilhos duplicados
function jaProcessado(responseId) {
  try {
    if (typeof CacheService !== "undefined" && CacheService.getScriptCache) {
      return CacheService.getScriptCache().get("PROC_" + responseId) === "1";
    }
  } catch (e) {
    console.log("Aviso: CacheService indisponível para verificação de duplicidade.");
  }
  return false;
}

function marcarComoProcessado(responseId) {
  try {
    if (typeof CacheService !== "undefined" && CacheService.getScriptCache) {
      CacheService.getScriptCache().put("PROC_" + responseId, "1", 21600);
    }
  } catch (e) {
    console.log("Aviso: CacheService indisponível para marcar envio processado.");
  }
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

// Remove caracteres problemáticos para Drive Desktop / downloads ZIP (Windows e macOS)
function sanitizarNomeArquivo(texto) {
  if (texto === null || texto === undefined) return "";
  return String(texto)
    .replace(/[\\/:*?"<>|\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
}

// Padroniza mês de referência (aceita "4", "04", "Abr", "Abril", "04 - Abril", etc.)
function normalizarMes(texto, usarPrefixoNumerico) {
  const norm = normalizar(texto);
  if (!norm) return "";

  let encontrado = null;

  // 1. Tenta correspondência por número do mês (ex.: "4", "04", "04 - ABRIL", "04/2026", "2026-04")
  const matchIso = norm.match(/^(?:19|20)\d{2}[\-/](0?[1-9]|1[0-2])$/);
  const matchNum = norm.match(/^(0?[1-9]|1[0-2])(?:\b|[\s\-/])/);
  if (matchIso) {
    encontrado = MAPA_MESES[parseInt(matchIso[1], 10) - 1];
  } else if (matchNum) {
    encontrado = MAPA_MESES[parseInt(matchNum[1], 10) - 1];
  }

  // 2. Tenta correspondência por nome completo ou abreviação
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

// Valida e extrai ano com 4 dígitos (ex.: "2026", "Ano 2026" -> "2026")
function normalizarAno(texto) {
  const norm = normalizar(texto);
  if (!norm) return "";
  const match = norm.match(/\b(19|20)\d{2}\b/);
  if (match) return match[0];
  return sanitizarNomeArquivo(norm);
}

// Valida sintaxe básica de endereço de e-mail
function validarEmail(email) {
  if (!email) return false;
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(String(email).trim());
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
