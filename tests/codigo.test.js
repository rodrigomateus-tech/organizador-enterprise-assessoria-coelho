/**
 * Suíte de testes reais de execução para codigo.gs (Organizador Enterprise 6.0).
 *
 * Carrega o arquivo codigo.gs integralmente dentro de um contexto V8 (Node vm)
 * com um simulador fiel das APIs do Google Apps Script (DriveApp, SpreadsheetApp,
 * MailApp, FormApp, ScriptApp, UrlFetchApp, LockService, Utilities, CacheService,
 * PropertiesService).
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const CODIGO_PATH = path.resolve(__dirname, "..", "codigo.gs");
const CODIGO_SOURCE = fs.readFileSync(CODIGO_PATH, "utf8");

// =====================================================================
//  SIMULADOR FIEL DO RUNTIME GOOGLE APPS SCRIPT (V8)
// =====================================================================
function criarIterator(itens) {
  let idx = 0;
  return {
    hasNext: () => idx < itens.length,
    next: () => {
      if (idx >= itens.length) throw new Error("Iterator vazio");
      return itens[idx++];
    }
  };
}

function criarAmbienteGAS(opcoes = {}) {
  let seqId = 1;
  const nextId = prefix => `${prefix}_${seqId++}`;

  const folders = new Map();
  const files = new Map();
  const spreadsheets = new Map();
  const cacheStore = new Map();
  const propsStore = new Map(Object.entries(opcoes.scriptProperties || {}));
  const sentEmails = [];
  const webhookCalls = [];
  const sleepCalls = [];
  const logs = [];
  const errors = [];
  const triggers = [];
  const formResponses = [];
  const formResponsesById = new Map();

  const fileGetCounters = new Map();
  let getFilesByNameCallCount = 0;
  const transientFailures = new Map(Object.entries(opcoes.transientFailures || {}));
  const transientMoveFailures = new Map(Object.entries(opcoes.transientMoveFailures || {}));
  let remainingCreateFileFailures = Number(opcoes.failCreateFileTimes || 0);

  function criarFolderObj(id, nome, parentId = null) {
    const folder = {
      _id: id,
      _name: nome,
      _parentId: parentId,
      _childFolderIds: [],
      _fileIds: [],
      getId: () => folder._id,
      getName: () => folder._name,
      getUrl: () => `https://drive.google.com/drive/folders/${folder._id}`,
      getFoldersByName: name => {
        const matches = folder._childFolderIds
          .map(cid => folders.get(cid))
          .filter(f => f && f._name === name);
        return criarIterator(matches);
      },
      createFolder: name => {
        const newId = nextId("fld");
        const child = criarFolderObj(newId, name, folder._id);
        folders.set(newId, child);
        folder._childFolderIds.push(newId);
        return child;
      },
      getFilesByName: name => {
        getFilesByNameCallCount++;
        const matches = folder._fileIds
          .map(fid => files.get(fid))
          .filter(f => f && f._name === name);
        return criarIterator(matches);
      },
      getFiles: () => criarIterator(folder._fileIds.map(fid => files.get(fid)).filter(Boolean)),
      createFile: blob => {
        if (remainingCreateFileFailures > 0) {
          remainingCreateFileFailures--;
          throw new Error("Erro simulado ao criar arquivo PDF no Drive");
        }
        const newId = nextId("pdf");
        const content = blob._content || "";
        const f = criarFileObj(newId, blob.getName(), folder._id, content.length, content, blob.getContentType());
        files.set(newId, f);
        folder._fileIds.push(newId);
        return f;
      }
    };
    return folder;
  }

  function criarFileObj(id, nome, parentId, size = 1024, content = "conteudo-binario", contentType = "application/pdf") {
    const file = {
      _id: id,
      _name: nome,
      _parentId: parentId,
      _size: size,
      _content: content,
      _contentType: contentType,
      getId: () => file._id,
      getName: () => file._name,
      getSize: () => file._size,
      getUrl: () => `https://drive.google.com/file/d/${file._id}/view`,
      setName: novoNome => {
        file._name = novoNome;
        return file;
      },
      getParents: () => {
        const parent = file._parentId ? folders.get(file._parentId) : null;
        return criarIterator(parent ? [parent] : []);
      },
      moveTo: destino => {
        const remMove = transientMoveFailures.get(file._id) || 0;
        if (remMove > 0) {
          transientMoveFailures.set(file._id, remMove - 1);
          throw new Error(`Erro transitório simulado em moveTo para ${file._id}`);
        }
        if (file._parentId && folders.has(file._parentId)) {
          const antiga = folders.get(file._parentId);
          antiga._fileIds = antiga._fileIds.filter(fid => fid !== file._id);
        }
        file._parentId = destino._id;
        if (!destino._fileIds.includes(file._id)) {
          destino._fileIds.push(file._id);
        }
        return file;
      },
      getBlob: () => criarBlob(file._content, file._contentType, file._name)
    };
    return file;
  }

  function criarBlob(content, contentType, name = "blob") {
    const blob = {
      _content: content,
      _contentType: contentType,
      _name: name,
      _sourceHtml: contentType === "text/html" ? content : null,
      getName: () => blob._name,
      setName: n => {
        blob._name = n;
        return blob;
      },
      getContentType: () => blob._contentType,
      getBytes: () => Buffer.from(String(blob._content), "utf8"),
      getDataAsString: () => String(blob._content),
      getAs: novoTipo => {
        const convertido = criarBlob(blob._content, novoTipo, blob._name);
        convertido._sourceHtml = blob._sourceHtml;
        return convertido;
      }
    };
    return blob;
  }

  function criarSheetObj(nome) {
    const rows = [];
    const styles = {};
    const richText = {};
    let conditionalFormatRules = [];
    let autoResizedRange = null;
    let frozenRows = 0;

    return {
      _name: nome,
      _rows: rows,
      _styles: styles,
      _richText: richText,
      _getAutoResizedRange: () => autoResizedRange,
      getConditionalFormatRules: () => conditionalFormatRules,
      setConditionalFormatRules: rules => {
        conditionalFormatRules = rules.slice();
      },
      autoResizeColumns: (startCol, numCols) => {
        autoResizedRange = { startCol, numCols };
      },
      getFrozenRows: () => frozenRows,
      setFrozenRows: n => {
        frozenRows = n;
      },
      getLastRow: () => rows.length,
      getDataRange: () => ({
        getValues: () => rows.map(r => r.slice())
      }),
      appendRow: row => {
        rows.push(row.slice());
      },
      getRange: (r, c, numR, numC) => {
        const key = `${r}:${c}:${numR}:${numC}`;
        styles[key] = styles[key] || {};
        return {
          _key: key,
          setFontWeight: v => { styles[key].fontWeight = v; },
          setBackground: v => { styles[key].background = v; },
          setFontColor: v => { styles[key].fontColor = v; },
          setRichTextValue: rt => { richText[`${r}:${c}`] = rt; }
        };
      }
    };
  }

  function criarSpreadsheetObj(id, nome) {
    const sheets = new Map();
    return {
      _id: id,
      _name: nome,
      _sheets: sheets,
      getName: () => nome,
      getSheetByName: n => sheets.get(n) || null,
      insertSheet: n => {
        const s = criarSheetObj(n);
        sheets.set(n, s);
        return s;
      }
    };
  }

  // Cria pasta raiz padrão do Google Drive e pasta de uploads do Forms
  const driveRoot = criarFolderObj("drive_root", "Meu Drive");
  const formsUploadRoot = criarFolderObj("forms_uploads", "Uploads Formulario", "drive_root");
  folders.set(driveRoot._id, driveRoot);
  folders.set(formsUploadRoot._id, formsUploadRoot);
  driveRoot._childFolderIds.push(formsUploadRoot._id);

  // Estado do LockService
  const lockState = {
    shouldFailLock: Boolean(opcoes.shouldFailLock),
    acquiredCount: 0,
    releasedCount: 0,
    currentlyLocked: false
  };

  const sandbox = {
    console: {
      log: msg => logs.push(String(msg)),
      error: msg => errors.push(String(msg))
    },
    MimeType: {
      HTML: "text/html",
      PDF: "application/pdf"
    },
    FormApp: {
      ItemType: {
        TEXT: "TEXT",
        LIST: "LIST",
        DATE: "DATE",
        FILE_UPLOAD: "FILE_UPLOAD"
      },
      getActiveForm: () => ({
        getId: () => "form_ativo_1",
        getResponse: id => formResponsesById.get(id) || null,
        getResponses: () => formResponses.slice()
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (lockState.shouldFailLock) return false;
          lockState.acquiredCount++;
          lockState.currentlyLocked = true;
          return true;
        },
        waitLock: () => {
          if (lockState.shouldFailLock) throw new Error("Lock timeout");
          lockState.acquiredCount++;
          lockState.currentlyLocked = true;
        },
        releaseLock: () => {
          lockState.releasedCount++;
          lockState.currentlyLocked = false;
        }
      })
    },
    Utilities: {
      formatDate: (date, tz, pattern) => {
        const d = new Date(date);
        const pad = n => String(n).padStart(2, "0");
        // Formata em UTC-3 (America/Sao_Paulo) de forma determinística
        const offsetMs = tz === "America/Sao_Paulo" ? -3 * 60 * 60 * 1000 : 0;
        const local = new Date(d.getTime() + offsetMs);
        const yyyy = local.getUTCFullYear();
        const MM = pad(local.getUTCMonth() + 1);
        const dd = pad(local.getUTCDate());
        const HH = pad(local.getUTCHours());
        const mm = pad(local.getUTCMinutes());
        const ss = pad(local.getUTCSeconds());
        return pattern
          .replace(/'às'/g, "às")
          .replace(/yyyy/g, yyyy)
          .replace(/MM/g, MM)
          .replace(/dd/g, dd)
          .replace(/HH/g, HH)
          .replace(/mm/g, mm)
          .replace(/ss/g, ss);
      },
      base64Encode: bytes => Buffer.from(bytes).toString("base64"),
      newBlob: (content, contentType, name) => criarBlob(content, contentType, name),
      sleep: ms => {
        sleepCalls.push(ms);
      }
    },
    DriveApp: {
      getRootFolder: () => driveRoot,
      getFolderById: id => {
        if (!folders.has(id)) throw new Error(`Pasta não encontrada: ${id}`);
        return folders.get(id);
      },
      getFileById: id => {
        fileGetCounters.set(id, (fileGetCounters.get(id) || 0) + 1);
        const remainingFails = transientFailures.get(id) || 0;
        if (remainingFails > 0) {
          transientFailures.set(id, remainingFails - 1);
          throw new Error(`Erro transitório simulado no Drive para ${id}`);
        }
        if (!files.has(id)) throw new Error(`Arquivo não encontrado: ${id}`);
        return files.get(id);
      }
    },
    SpreadsheetApp: {
      openById: id => {
        if (!spreadsheets.has(id)) throw new Error(`Planilha não encontrada: ${id}`);
        return spreadsheets.get(id);
      },
      newConditionalFormatRule: () => {
        const rule = {};
        const builder = {
          whenTextEqualTo: v => { rule.textEqualTo = v; return builder; },
          setBackground: bg => { rule.background = bg; return builder; },
          setFontColor: fg => { rule.fontColor = fg; return builder; },
          setRanges: ranges => { rule.ranges = ranges; return builder; },
          build: () => Object.assign({}, rule)
        };
        return builder;
      },
      newRichTextValue: () => {
        const rt = {};
        const builder = {
          setText: txt => { rt.text = txt; return builder; },
          setLinkUrl: url => { rt.linkUrl = url; return builder; },
          build: () => Object.assign({}, rt)
        };
        return builder;
      }
    },
    UrlFetchApp: {
      fetch: (url, params) => {
        webhookCalls.push({ url, params });
        const statusCode = Number(opcoes.webhookStatusCode || 200);
        return {
          getResponseCode: () => statusCode,
          getContentText: () => "ok"
        };
      }
    },
    MailApp: {
      sendEmail: (...args) => {
        if (opcoes.failMailFor && args[0] && String(args[0].to || "").includes(opcoes.failMailFor)) {
          throw new Error(`Falha simulada ao enviar e-mail para ${args[0].to}`);
        }
        if (typeof args[0] === "object") {
          sentEmails.push(args[0]);
        } else {
          sentEmails.push({ to: args[0], subject: args[1], body: args[2] });
        }
      },
      getRemainingDailyQuota: () => (opcoes.remainingQuota !== undefined ? opcoes.remainingQuota : 95)
    },
    // Propositalmente NÃO definimos GmailApp para garantir que o código não depende mais dele!
    CacheService: {
      getScriptCache: () => ({
        get: key => (cacheStore.has(key) ? cacheStore.get(key) : null),
        put: (key, val) => {
          cacheStore.set(key, String(val));
        }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => Object.fromEntries(propsStore.entries()),
        getProperty: key => (propsStore.has(key) ? propsStore.get(key) : null),
        setProperty: (key, val) => {
          propsStore.set(key, String(val));
        }
      })
    }
  };

  if (opcoes.enableScriptApp) {
    sandbox.ScriptApp = {
      getProjectTriggers: () => triggers.slice(),
      newTrigger: handlerName => {
        const trig = { handlerName, form: null, onSubmit: false };
        const builder = {
          forForm: form => { trig.form = form; return builder; },
          onFormSubmit: () => { trig.onSubmit = true; return builder; },
          create: () => {
            const created = {
              getHandlerFunction: () => trig.handlerName,
              _meta: trig
            };
            triggers.push(created);
            return created;
          }
        };
        return builder;
      }
    };
  }

  vm.createContext(sandbox);
  vm.runInContext(CODIGO_SOURCE, sandbox, { filename: "codigo.gs" });

  // Aplica overrides diretos no CONFIG (binding lexical const no escopo V8)
  if (opcoes.configOverrides) {
    const configObj = vm.runInContext("CONFIG", sandbox);
    Object.assign(configObj, opcoes.configOverrides);
  }

  return {
    ctx: sandbox,
    folders,
    files,
    spreadsheets,
    cacheStore,
    propsStore,
    sentEmails,
    webhookCalls,
    sleepCalls,
    logs,
    errors,
    triggers,
    lockState,
    fileGetCounters,
    getFilesByNameCallCount: () => getFilesByNameCallCount,
    driveRoot,
    formsUploadRoot,
    addUploadedFile: (id, nome, size = 2048, parentId = "forms_uploads") => {
      const f = criarFileObj(id, nome, parentId, size);
      files.set(id, f);
      if (parentId && folders.has(parentId)) {
        folders.get(parentId)._fileIds.push(id);
      }
      return f;
    },
    addLogoFile: (id, content = "PNGDATA", sizeOverride = null) => {
      const size = sizeOverride !== null ? sizeOverride : content.length;
      const f = criarFileObj(id, "logo.png", "drive_root", size, content, "image/png");
      files.set(id, f);
      return f;
    },
    addRootFolder: (id, nome) => {
      const fld = criarFolderObj(id, nome, "drive_root");
      folders.set(id, fld);
      driveRoot._childFolderIds.push(id);
      return fld;
    },
    addSpreadsheet: (id, nome = "Painel Log") => {
      const ss = criarSpreadsheetObj(id, nome);
      spreadsheets.set(id, ss);
      return ss;
    },
    registerFormResponse: evento => {
      const r = evento.response;
      formResponses.push(r);
      if (r && typeof r.getId === "function") {
        formResponsesById.set(r.getId(), r);
      }
      return r;
    },
    criarEventoFormulario: ({ responseId = "resp_1", respondentEmail = "", itens = [] }) => ({
      response: {
        getId: () => responseId,
        getRespondentEmail: () => respondentEmail,
        getItemResponses: () =>
          itens.map(({ titulo, tipo = "TEXT", resposta }) => ({
            getItem: () => ({
              getTitle: () => titulo,
              getType: () => tipo
            }),
            getResponse: () => resposta
          }))
      }
    })
  };
}

function encontrarSubpasta(env, pastaPai, nome) {
  const it = pastaPai.getFoldersByName(nome);
  return it.hasNext() ? it.next() : null;
}

// =====================================================================
//  RUNNER DE TESTES
// =====================================================================
const testes = [];
function test(nome, fn) {
  testes.push({ nome, fn });
}

// ---------------------------------------------------------------------
// 1. Fluxo completo padrão (Happy Path)
// ---------------------------------------------------------------------
test("1. Fluxo completo padrão: pastas, renomeação, PDF, e-mails HTML com anexo e log formatado", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "escritorio@assessoriacoelho.com.br",
      EMAIL_RESPOSTA: "contato@assessoriacoelho.com.br",
      ID_LOGO: "logo_1",
      ID_PLANILHA_LOG: "sheet_1"
    }
  });

  env.addLogoFile("logo_1", "FAKE_PNG_BYTES");
  env.addSpreadsheet("sheet_1", "Log Assessoria Coelho");
  env.addUploadedFile("arq_1", "nota_fiscal.pdf", 153600);
  env.addUploadedFile("arq_2", "extrato_março.xlsx", 51200);

  const evento = env.criarEventoFormulario({
    responseId: "resp_happy_01",
    itens: [
      { titulo: "Nome da Empresa", resposta: "  Padaria São   João Ltda  " },
      { titulo: "Mês de Referência", resposta: "Março" },
      { titulo: "Ano de Referência", resposta: "2026" },
      { titulo: "E-mail da Empresa", resposta: "Financeiro@PadariaSJ.com.br" },
      { titulo: "Anexar Documentos", tipo: "FILE_UPLOAD", resposta: ["arq_1", "arq_2"] }
    ]
  });

  const resultado = env.ctx.aoEnviarFormulario(evento);

  assert.strictEqual(resultado.status, "OK");
  assert.strictEqual(resultado.empresa, "PADARIA SAO JOAO LTDA");
  assert.strictEqual(resultado.mes, "03 - MARCO");
  assert.strictEqual(resultado.ano, "2026");
  assert.strictEqual(resultado.qtdArquivos, 2);
  assert.match(resultado.protocoloId, /^AC-\d{8}-\d{6}-[A-Z0-9]{4}$/);

  // Verifica hierarquia de pastas: Uploads / PADARIA SAO JOAO LTDA / 2026 / 03 - MARCO
  const pastaEmpresa = encontrarSubpasta(env, env.formsUploadRoot, "PADARIA SAO JOAO LTDA");
  assert.ok(pastaEmpresa, "Pasta da empresa deveria existir");
  const pastaAno = encontrarSubpasta(env, pastaEmpresa, "2026");
  assert.ok(pastaAno, "Pasta do ano deveria existir");
  const pastaMes = encontrarSubpasta(env, pastaAno, "03 - MARCO");
  assert.ok(pastaMes, "Pasta do mês cronológico deveria existir");

  // Verifica arquivos renomeados e movidos (sem barra '/' no nome!)
  const arq1 = env.files.get("arq_1");
  const arq2 = env.files.get("arq_2");
  assert.strictEqual(arq1._parentId, pastaMes._id);
  assert.strictEqual(arq2._parentId, pastaMes._id);
  assert.strictEqual(arq1._name, "PADARIA SAO JOAO LTDA - 03 - MARCO - 2026 - nota_fiscal.pdf");
  assert.strictEqual(arq2._name, "PADARIA SAO JOAO LTDA - 03 - MARCO - 2026 - extrato_março.xlsx");
  assert.ok(!arq1._name.includes("/"), "Nome do arquivo não deve conter '/'");

  // Verifica PDF de protocolo na pasta do mês
  const arquivosPastaMes = pastaMes._fileIds.map(id => env.files.get(id));
  const pdf = arquivosPastaMes.find(f => f._name.startsWith("PROTOCOLO - "));
  assert.ok(pdf, "PDF de protocolo deveria ter sido criado na pasta do mês");
  assert.ok(pdf._name.includes(resultado.protocoloId), "Nome do PDF deve conter o nº de protocolo");
  assert.ok(pdf._content.includes("data:image/png;base64,"), "PDF deve conter a logo em base64");
  assert.ok(pdf._content.includes("nota_fiscal.pdf"), "PDF deve listar nota_fiscal.pdf");
  assert.ok(pdf._content.includes("150,0 KB"), "PDF deve exibir tamanho formatado");

  // Verifica e-mails enviados via MailApp (sem GmailApp!)
  assert.strictEqual(env.sentEmails.length, 2);
  const emailEscritorio = env.sentEmails[0];
  const emailCliente = env.sentEmails[1];

  assert.strictEqual(emailEscritorio.to, "escritorio@assessoriacoelho.com.br");
  assert.ok(emailEscritorio.subject.includes(resultado.protocoloId));
  assert.ok(emailEscritorio.htmlBody.includes(pastaMes.getUrl()), "E-mail do escritório deve incluir link da pasta");
  assert.ok(emailEscritorio.htmlBody.includes(pdf.getUrl()), "E-mail do escritório deve incluir link do PDF");

  assert.strictEqual(emailCliente.to, "financeiro@padariasj.com.br");
  assert.strictEqual(emailCliente.replyTo, "contato@assessoriacoelho.com.br");
  assert.strictEqual(emailCliente.attachments.length, 1, "Cliente deve receber o PDF de protocolo em anexo");
  assert.strictEqual(emailCliente.attachments[0].getName(), pdf._name);

  // Verifica planilha de log
  const aba = env.spreadsheets.get("sheet_1").getSheetByName("Registros");
  assert.ok(aba, "Aba Registros deveria ter sido criada");
  assert.strictEqual(aba.getLastRow(), 2);
  assert.strictEqual(aba.getFrozenRows(), 1);
  assert.strictEqual(aba._styles["1:1:1:12"].fontWeight, "bold");
  assert.strictEqual(aba._rows[1][0], resultado.protocoloId);
  assert.strictEqual(aba._rows[1][2], "PADARIA SAO JOAO LTDA");
  assert.strictEqual(aba._rows[1][6], 2);
  assert.strictEqual(aba._rows[1][8], "OK");
  assert.strictEqual(aba._rows[1][9], pastaMes.getUrl());

  // Verifica Lock adquirido e liberado
  assert.strictEqual(env.lockState.acquiredCount, 1);
  assert.strictEqual(env.lockState.releasedCount, 1);
  assert.strictEqual(env.lockState.currentlyLocked, false);
});

// ---------------------------------------------------------------------
// 2. Múltiplos campos FILE_UPLOAD + campo vazio + deduplicação de ID
// ---------------------------------------------------------------------
test("2. Múltiplos campos FILE_UPLOAD acumulam arquivos sem sobrescrever nem falhar em campo vazio", () => {
  const env = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com" }
  });
  env.addUploadedFile("f1", "nf1.pdf", 1000);
  env.addUploadedFile("f2", "nf2.pdf", 2000);
  env.addUploadedFile("f3", "extrato.pdf", 3000);

  const evento = env.criarEventoFormulario({
    responseId: "resp_multi_upload",
    itens: [
      { titulo: "Nome da sua empresa", resposta: "Tech Solutions" },
      { titulo: "Mês", resposta: "4" },
      { titulo: "Ano", resposta: "2026" },
      { titulo: "Notas Fiscais", tipo: "FILE_UPLOAD", resposta: ["f1", "f2"] },
      { titulo: "Extratos Bancários", tipo: "FILE_UPLOAD", resposta: "f3" },
      { titulo: "Folha de Pagamento (opcional)", tipo: "FILE_UPLOAD", resposta: null },
      { titulo: "Outros (duplicado)", tipo: "FILE_UPLOAD", resposta: ["f2", ""] }
    ]
  });

  const res = env.ctx.aoEnviarFormulario(evento);
  assert.strictEqual(res.status, "OK");
  assert.strictEqual(res.qtdArquivos, 3, "Todos os 3 arquivos únicos devem ser processados");
  assert.strictEqual(res.mes, "04 - ABRIL");
});

// ---------------------------------------------------------------------
// 3. Coleta nativa de e-mail do Google Forms
// ---------------------------------------------------------------------
test("3. Coleta nativa getRespondentEmail() envia confirmação mesmo sem pergunta de e-mail", () => {
  const env = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com" }
  });
  env.addUploadedFile("f1", "balancete.pdf", 4096);

  const evento = env.criarEventoFormulario({
    responseId: "resp_native_email",
    respondentEmail: "diretoria@cliente.com.br",
    itens: [
      { titulo: "Razão Social", resposta: "Alpha Indústria" },
      { titulo: "Competência", resposta: "Jan" },
      { titulo: "Ano", resposta: "2026" },
      { titulo: "Arquivos", tipo: "FILE_UPLOAD", resposta: ["f1"] }
    ]
  });

  const res = env.ctx.aoEnviarFormulario(evento);
  assert.strictEqual(res.status, "OK");
  assert.strictEqual(env.sentEmails.length, 2);
  assert.strictEqual(env.sentEmails[1].to, "diretoria@cliente.com.br");
});

// ---------------------------------------------------------------------
// 4. Prevenção de falsos positivos nos títulos das perguntas
// ---------------------------------------------------------------------
test("4. Perguntas distratoras (Plano, Anotações, Mesmo, CNPJ da Empresa) não corrompem extração", () => {
  const env = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com" }
  });
  env.addUploadedFile("f1", "doc.pdf", 1024);

  const evento = env.criarEventoFormulario({
    responseId: "resp_distrators",
    itens: [
      { titulo: "Nome da Empresa", resposta: "Beta Serviços" },
      { titulo: "CNPJ da Empresa", resposta: "12.345.678/0001-99" },
      { titulo: "E-mail da Empresa", resposta: "contato@beta.com" },
      { titulo: "Plano de Contas", resposta: "SIMPLES NACIONAL" },
      { titulo: "Anotações adicionais", resposta: "Nenhuma observação" },
      { titulo: "Mesmo contador do mês passado?", resposta: "Sim" },
      { titulo: "Mês/Ano de Referência", resposta: "05/2026" },
      { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
    ]
  });

  const res = env.ctx.aoEnviarFormulario(evento);
  assert.strictEqual(res.status, "OK");
  assert.strictEqual(res.empresa, "BETA SERVICOS");
  assert.strictEqual(res.mes, "05 - MAIO");
  assert.strictEqual(res.ano, "2026");
  assert.strictEqual(env.sentEmails[1].to, "contato@beta.com");
});

// ---------------------------------------------------------------------
// 5. Idempotência contra disparos duplicados do trigger
// ---------------------------------------------------------------------
test("5. Idempotência: disparo duplicado com mesmo responseId é ignorado com segurança", () => {
  const env = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com", ID_PLANILHA_LOG: "sheet_dup" }
  });
  env.addSpreadsheet("sheet_dup");
  env.addUploadedFile("f1", "recibo.pdf", 1024);

  const evento = env.criarEventoFormulario({
    responseId: "resp_idempotencia_99",
    itens: [
      { titulo: "Empresa", resposta: "Gama Ltda" },
      { titulo: "Mês", resposta: "Junho" },
      { titulo: "Ano", resposta: "2026" },
      { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
    ]
  });

  const r1 = env.ctx.aoEnviarFormulario(evento);
  const r2 = env.ctx.aoEnviarFormulario(evento);

  assert.strictEqual(r1.status, "OK");
  assert.strictEqual(r2.status, "DUPLICADO");
  assert.strictEqual(env.sentEmails.length, 1, "Não deve reenviar e-mail no disparo duplicado");
  assert.strictEqual(env.spreadsheets.get("sheet_dup").getSheetByName("Registros").getLastRow(), 2);
});

// ---------------------------------------------------------------------
// 6. Dois envios no mesmo mês + colisão de nomes de arquivo
// ---------------------------------------------------------------------
test("6. Envios múltiplos no mesmo mês reutilizam pastas, evitam colisão de arquivo e geram protocolos únicos", () => {
  const env = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com" }
  });
  env.addUploadedFile("f1", "nota.pdf", 1024);
  env.addUploadedFile("f2", "nota.pdf", 2048);

  const ev1 = env.criarEventoFormulario({
    responseId: "resp_lote_1",
    itens: [
      { titulo: "Nome da Empresa", resposta: "Delta Comércio" },
      { titulo: "Mês", resposta: "Agosto" },
      { titulo: "Ano", resposta: "2026" },
      { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
    ]
  });

  const ev2 = env.criarEventoFormulario({
    responseId: "resp_lote_2",
    itens: [
      { titulo: "Nome da Empresa", resposta: "Delta Comércio" },
      { titulo: "Mês", resposta: "08" },
      { titulo: "Ano", resposta: "2026" },
      { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f2"] }
    ]
  });

  const r1 = env.ctx.aoEnviarFormulario(ev1);
  const r2 = env.ctx.aoEnviarFormulario(ev2);

  assert.strictEqual(r1.status, "OK");
  assert.strictEqual(r2.status, "OK");
  assert.notStrictEqual(r1.protocoloId, r2.protocoloId, "Protocolos devem ser distintos");
  assert.strictEqual(r1.linkPasta, r2.linkPasta, "Mesma pasta deve ser reutilizada");

  assert.strictEqual(env.files.get("f1")._name, "DELTA COMERCIO - 08 - AGOSTO - 2026 - nota.pdf");
  assert.strictEqual(env.files.get("f2")._name, "DELTA COMERCIO - 08 - AGOSTO - 2026 - nota (2).pdf");
});

// ---------------------------------------------------------------------
// 7. Segurança: XSS / HTML Injection, Formula Injection e caracteres inválidos
// ---------------------------------------------------------------------
test("7. Segurança: sanitiza caracteres ilegais, escapa HTML (XSS) e bloqueia Formula Injection na planilha", () => {
  const env = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com", ID_PLANILHA_LOG: "sheet_sec" }
  });
  env.addSpreadsheet("sheet_sec");
  env.addUploadedFile("f1", "<b>nota&1</b>.pdf", 500);

  const evento = env.criarEventoFormulario({
    responseId: "resp_sec_01",
    itens: [
      { titulo: "Nome da Empresa", resposta: '=HYPERLINK("http://evil") & <script>alert(1)</script> A/B:C' },
      { titulo: "Mês", resposta: "Setembro" },
      { titulo: "Ano", resposta: "2026" },
      { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
    ]
  });

  const res = env.ctx.aoEnviarFormulario(evento);
  assert.strictEqual(res.status, "OK");

  // Nenhum caractere proibido de filesystem no nome da pasta/arquivo
  assert.ok(!/[\\/:*?"<>|]/.test(res.empresa), "Nome da empresa não deve conter caracteres inválidos de caminho");
  const arquivoMovido = env.files.get("f1");
  assert.ok(!/[\\/:*?"<>|]/.test(arquivoMovido._name), "Nome do arquivo não deve conter caracteres inválidos");

  // PDF e e-mail devem escapar tags HTML do nome original do arquivo
  const pastaEmpresa = encontrarSubpasta(env, env.formsUploadRoot, res.empresa);
  const pastaMes = encontrarSubpasta(env, encontrarSubpasta(env, pastaEmpresa, "2026"), "09 - SETEMBRO");
  const pdf = pastaMes._fileIds.map(id => env.files.get(id)).find(f => f._name.startsWith("PROTOCOLO - "));

  assert.ok(!pdf._content.includes("<b>nota&1</b>"), "HTML não escapado encontrado no PDF");
  assert.ok(pdf._content.includes("&lt;b&gt;nota&amp;1&lt;/b&gt;.pdf"), "Nome do arquivo deve estar escapado no PDF");
  assert.ok(!env.sentEmails[0].htmlBody.includes("<b>nota&1</b>"), "HTML não escapado encontrado no e-mail");

  // Planilha protege contra Formula Injection
  const linha = env.spreadsheets.get("sheet_sec").getSheetByName("Registros")._rows[1];
  assert.ok(linha[2].startsWith("'="), `Célula iniciada com '=' deve receber apóstrofo de proteção (recebido: ${linha[2]})`);
});

// ---------------------------------------------------------------------
// 8. Fallback sem logo + Cache da logo no CacheService
// ---------------------------------------------------------------------
test("8. Logo ausente usa cabeçalho textual elegante; logo válida é cacheada entre execuções", () => {
  // Parte A: sem logo
  const envSemLogo = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com" }
  });
  envSemLogo.addUploadedFile("f1", "a.pdf", 100);
  const resSemLogo = envSemLogo.ctx.aoEnviarFormulario(
    envSemLogo.criarEventoFormulario({
      responseId: "resp_nologo",
      itens: [
        { titulo: "Empresa", resposta: "Sem Logo SA" },
        { titulo: "Mês", resposta: "Outubro" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );
  assert.strictEqual(resSemLogo.status, "OK");
  const pdfSemLogo = [...envSemLogo.files.values()].find(f => f._name.startsWith("PROTOCOLO - "));
  assert.ok(!pdfSemLogo._content.includes("<img "), "Não deve renderizar tag <img> quebrada quando não há logo");
  assert.ok(pdfSemLogo._content.includes("ASSESSORIA COELHO"), "Deve renderizar fallback textual da marca");

  // Parte B: com logo -> 2 envios devem ler o arquivo da logo no Drive apenas 1 vez
  const envComLogo = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com", ID_LOGO: "logo_cache" }
  });
  envComLogo.addLogoFile("logo_cache", "PNG_BYTES");
  envComLogo.addUploadedFile("f1", "a.pdf", 100);
  envComLogo.addUploadedFile("f2", "b.pdf", 100);

  envComLogo.ctx.aoEnviarFormulario(
    envComLogo.criarEventoFormulario({
      responseId: "resp_cache_1",
      itens: [
        { titulo: "Empresa", resposta: "Cache SA" },
        { titulo: "Mês", resposta: "Novembro" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );
  envComLogo.ctx.aoEnviarFormulario(
    envComLogo.criarEventoFormulario({
      responseId: "resp_cache_2",
      itens: [
        { titulo: "Empresa", resposta: "Cache SA" },
        { titulo: "Mês", resposta: "Novembro" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f2"] }
      ]
    })
  );

  assert.strictEqual(envComLogo.fileGetCounters.get("logo_cache"), 1, "Logo deveria ser lida do Drive apenas uma vez (cacheada na 2ª)");
});

// ---------------------------------------------------------------------
// 9. Retry com backoff exponencial em falha transitória do Drive
// ---------------------------------------------------------------------
test("9. Retry com backoff exponencial recupera falhas transitórias do Drive", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      MAX_TENTATIVAS_RETRY: 3,
      DELAY_RETRY_MS: 200
    },
    transientFailures: { f_instavel: 2 } // falha 2 vezes, funciona na 3ª!
  });
  env.addUploadedFile("f_instavel", "imposto.pdf", 5000);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_retry",
      itens: [
        { titulo: "Empresa", resposta: "Resiliente Ltda" },
        { titulo: "Mês", resposta: "Dezembro" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f_instavel"] }
      ]
    })
  );

  assert.strictEqual(res.status, "OK");
  assert.deepStrictEqual(env.sleepCalls, [200, 400], "Backoff exponencial esperado: 200ms e 400ms");
});

// ---------------------------------------------------------------------
// 10. Isolamento de falhas parciais (arquivo corrompido + e-mail inválido)
// ---------------------------------------------------------------------
test("10. Falhas parciais não abortam o lote: registra PARCIAL e preserva arquivos válidos", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      ID_PLANILHA_LOG: "sheet_partial",
      DELAY_RETRY_MS: 0
    }
  });
  env.addSpreadsheet("sheet_partial");
  env.addUploadedFile("f_ok", "valido.pdf", 1024);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_parcial",
      itens: [
        { titulo: "Empresa", resposta: "Parcial SA" },
        { titulo: "Mês", resposta: "Fevereiro" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "E-mail", resposta: "email_invalido_sem_arroba" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f_ok", "id_inexistente"] }
      ]
    })
  );

  assert.strictEqual(res.status, "PARCIAL");
  assert.strictEqual(res.qtdArquivos, 1);
  assert.strictEqual(env.sentEmails.length, 1, "Apenas escritório deve ser notificado (e-mail inválido do cliente é ignorado)");
  assert.ok(env.sentEmails[0].subject.startsWith("[SISTEMA - PARCIAL]"));

  const linha = env.spreadsheets.get("sheet_partial").getSheetByName("Registros")._rows[1];
  assert.strictEqual(linha[8], "PARCIAL");
  assert.ok(linha[11].includes("1 arquivo(s) falharam"));
  assert.ok(linha[11].includes("E-mail cliente inválido"));
});

// ---------------------------------------------------------------------
// 11. Erro fatal: Lock timeout & evento inválido -> Log ERRO + Alerta + Sem release indevido
// ---------------------------------------------------------------------
test("11. Falha de LockService ou evento inválido registra ERRO no painel e envia alerta ao admin", () => {
  // Cenário A: Lock timeout
  const envLock = criarAmbienteGAS({
    shouldFailLock: true,
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      EMAIL_ALERTA_ERRO: "ti@coelho.com",
      ID_PLANILHA_LOG: "sheet_err"
    }
  });
  envLock.addSpreadsheet("sheet_err");

  const resLock = envLock.ctx.aoEnviarFormulario(
    envLock.criarEventoFormulario({ responseId: "resp_lock", itens: [] })
  );

  assert.strictEqual(resLock.status, "ERRO");
  assert.strictEqual(envLock.lockState.releasedCount, 0, "Não deve chamar releaseLock se não adquiriu o lock");
  assert.strictEqual(envLock.sentEmails.length, 1);
  assert.strictEqual(envLock.sentEmails[0].to, "ti@coelho.com");
  assert.ok(envLock.sentEmails[0].subject.startsWith("[ERRO]"));
  assert.strictEqual(envLock.spreadsheets.get("sheet_err").getSheetByName("Registros")._rows[1][8], "ERRO");

  // Cenário B: Execução manual sem argumento `e`
  const envSemEvento = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com" }
  });
  const resSemEvento = envSemEvento.ctx.aoEnviarFormulario(undefined);
  assert.strictEqual(resSemEvento.status, "ERRO");
  assert.ok(resSemEvento.erro.includes("Evento de formulário inválido"));
});

// ---------------------------------------------------------------------
// 12. Envio sem arquivos anexados
// ---------------------------------------------------------------------
test("12. Envio sem arquivos retorna SEM_ARQUIVOS sem criar pastas nem disparar e-mails", () => {
  const env = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com" }
  });

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_empty",
      itens: [
        { titulo: "Empresa", resposta: "Vazia Ltda" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: [] }
      ]
    })
  );

  assert.strictEqual(res.status, "SEM_ARQUIVOS");
  assert.strictEqual(env.sentEmails.length, 0);
  assert.strictEqual(env.formsUploadRoot._childFolderIds.length, 0);
});

// ---------------------------------------------------------------------
// 13. Overrides via ScriptProperties + Pasta Raiz customizada + verificarConfiguracao()
// ---------------------------------------------------------------------
test("13. ScriptProperties sobrescreve CONFIG, usa ID_PASTA_RAIZ e verificarConfiguracao() diagnostica tudo", () => {
  const env = criarAmbienteGAS({
    // Mantém CONFIG com placeholders padrão e configura tudo via PropertiesService!
    scriptProperties: {
      EMAIL_DESTINO: "secret@assessoria.com.br",
      ID_PASTA_RAIZ: "pasta_raiz_custom",
      ID_PLANILHA_LOG: "sheet_props",
      ID_LOGO: "logo_props"
    }
  });
  const raizCustom = env.addRootFolder("pasta_raiz_custom", "CLIENTES_COELHO");
  env.addSpreadsheet("sheet_props", "Painel Seguro");
  env.addLogoFile("logo_props");
  env.addUploadedFile("f1", "guia_das.pdf", 2048);

  const diag = env.ctx.verificarConfiguracao();
  assert.strictEqual(diag.emailDestinoValido, true);
  assert.strictEqual(diag.logoAcessivel, true);
  assert.strictEqual(diag.pastaRaizAcessivel, true);
  assert.strictEqual(diag.planilhaLogAcessivel, true);
  assert.strictEqual(diag.cotaDiariaEmailRestante, 95);
  assert.strictEqual(diag.avisos.length, 0);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_props",
      itens: [
        { titulo: "Empresa", resposta: "Omega Tech" },
        { titulo: "Mês", resposta: "2026-07" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );

  assert.strictEqual(res.status, "OK");
  assert.ok(encontrarSubpasta(env, raizCustom, "OMEGA TECH"), "Pasta deveria ser criada sob ID_PASTA_RAIZ");
  assert.strictEqual(env.formsUploadRoot._childFolderIds.length, 0, "Não deveria criar pastas em forms_uploads");
  assert.strictEqual(env.sentEmails[0].to, "secret@assessoria.com.br");
});

// ---------------------------------------------------------------------
// 14. Testes unitários das funções auxiliares
// ---------------------------------------------------------------------
test("14. Funções auxiliares (normalizarMes, normalizarAno, validarEmail, formatarTamanho, escaparHtml)", () => {
  const env = criarAmbienteGAS();
  const c = env.ctx;

  // normalizarMes
  assert.strictEqual(c.normalizarMes("1", true), "01 - JANEIRO");
  assert.strictEqual(c.normalizarMes("04", true), "04 - ABRIL");
  assert.strictEqual(c.normalizarMes("Março", true), "03 - MARCO");
  assert.strictEqual(c.normalizarMes("mar", true), "03 - MARCO");
  assert.strictEqual(c.normalizarMes("12 - Dezembro", true), "12 - DEZEMBRO");
  assert.strictEqual(c.normalizarMes("04/2026", true), "04 - ABRIL");
  assert.strictEqual(c.normalizarMes("2026-11", true), "11 - NOVEMBRO");
  assert.strictEqual(c.normalizarMes("Abril", false), "ABRIL");
  assert.strictEqual(c.normalizarMes("13º Salário", true), "13º SALARIO");

  // normalizarAno
  assert.strictEqual(c.normalizarAno(" 2026 "), "2026");
  assert.strictEqual(c.normalizarAno("Ano base 2025"), "2025");

  // validarEmail
  assert.strictEqual(c.validarEmail("cliente@empresa.com.br"), true);
  assert.strictEqual(c.validarEmail("invalido@"), false);
  assert.strictEqual(c.validarEmail("joao@gmail,com"), false);
  assert.strictEqual(c.validarEmail(""), false);

  // formatarTamanhoArquivo
  assert.strictEqual(c.formatarTamanhoArquivo(0), "0 B");
  assert.strictEqual(c.formatarTamanhoArquivo(512), "512 B");
  assert.strictEqual(c.formatarTamanhoArquivo(1536), "1,5 KB");
  assert.strictEqual(c.formatarTamanhoArquivo(2.5 * 1024 * 1024), "2,5 MB");

  // escaparHtml e sanitizarCelulaPlanilha
  assert.strictEqual(c.escaparHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.strictEqual(c.sanitizarCelulaPlanilha("=SUM(A1:A5)"), "'=SUM(A1:A5)");
  assert.strictEqual(c.sanitizarCelulaPlanilha("+cmd|'/C calc'!A0"), "'+cmd|'/C calc'!A0");
  assert.strictEqual(c.sanitizarCelulaPlanilha("EMPRESA NORMAL"), "EMPRESA NORMAL");
});

// ---------------------------------------------------------------------
// 15. Falha isolada no e-mail do cliente não gera falso [ERRO] fatal
// ---------------------------------------------------------------------
test("15. Falha no envio do e-mail ao cliente mantém status PARCIAL sem abortar protocolo nem log", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      ID_PLANILHA_LOG: "sheet_mail_fail"
    },
    failMailFor: "cliente@falha.com"
  });
  env.addSpreadsheet("sheet_mail_fail");
  env.addUploadedFile("f1", "boleto.pdf", 4096);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_mail_fail",
      itens: [
        { titulo: "Nome da Empresa", resposta: "Cliente Bounce Ltda" },
        { titulo: "Mês", resposta: "Abril" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "E-mail", resposta: "cliente@falha.com" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );

  assert.strictEqual(res.status, "PARCIAL");
  assert.strictEqual(env.sentEmails.length, 1, "Escritório deve ter sido notificado normalmente");
  assert.strictEqual(env.sentEmails[0].to, "equipe@coelho.com");
  const linha = env.spreadsheets.get("sheet_mail_fail").getSheetByName("Registros")._rows[1];
  assert.strictEqual(linha[8], "PARCIAL");
  assert.ok(linha[11].includes("Erro e-mail cliente"));
});

// ---------------------------------------------------------------------
// 16. Arquivo órfão (sem pasta pai) + arquivo sem extensão com colisão + sem prefixo duplo
// ---------------------------------------------------------------------
test("16. Arquivo órfão usa Drive root, evita prefixo duplicado e resolve colisão sem extensão", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE: false
    }
  });
  // Arquivo órfão (parentId = null) e sem extensão
  env.addUploadedFile("f1", "comprovante", 500, null);
  env.addUploadedFile("f2", "EMPRESA ORFA - 01 - JANEIRO - 2026 - comprovante", 600, null);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_orphan",
      respondentEmail: "cliente@orfa.com",
      itens: [
        { titulo: "Nome da Empresa", resposta: "... Empresa Órfã ...\n" },
        { titulo: "Mês", resposta: "Janeiro" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1", "f2"] }
      ]
    })
  );

  assert.strictEqual(res.status, "OK");
  assert.strictEqual(res.empresa, "EMPRESA ORFA");
  assert.ok(encontrarSubpasta(env, env.driveRoot, "EMPRESA ORFA"), "Deveria usar Drive root como fallback");
  assert.strictEqual(env.files.get("f1")._name, "EMPRESA ORFA - 01 - JANEIRO - 2026 - comprovante");
  assert.strictEqual(env.files.get("f2")._name, "EMPRESA ORFA - 01 - JANEIRO - 2026 - comprovante (2)");
  assert.strictEqual(env.sentEmails[1].attachments, undefined, "Sem anexo quando ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE=false");
  assert.ok(!env.sentEmails[1].body.includes("segue anexado"), "Texto não deve citar anexo quando desabilitado");
});

// ---------------------------------------------------------------------
// 17. Proteção contra envio de e-mail para placeholder não configurado
// ---------------------------------------------------------------------
test("17. EMAIL_DESTINO com placeholder não dispara e-mail para seuemail@dominio.com", () => {
  const env = criarAmbienteGAS(); // usa CONFIG padrão com placeholders
  env.addUploadedFile("f1", "doc.pdf", 1024);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_placeholder",
      itens: [
        { titulo: "Empresa", resposta: "Teste Placeholder" },
        { titulo: "Mês", resposta: "Maio" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );

  assert.strictEqual(res.status, "PARCIAL");
  assert.strictEqual(env.sentEmails.length, 0, "Não deve enviar e-mail para placeholder seuemail@dominio.com");
  assert.ok(res.observacoes[0].includes("EMAIL_DESTINO não configurado"));

  const diag = env.ctx.verificarConfiguracao();
  assert.strictEqual(diag.emailDestinoValido, false);
  assert.ok(diag.avisos.length >= 2);
});

// ---------------------------------------------------------------------
// 18. Falha no 1º arquivo sem ID_PASTA_RAIZ usa fallback para próximo arquivo válido
// ---------------------------------------------------------------------
test("18. Falha no 1º arquivo sem ID_PASTA_RAIZ não aborta o lote: usa 2º arquivo para obter pasta raiz", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      DELAY_RETRY_MS: 0
    }
  });
  env.addUploadedFile("f_valido", "balanco.pdf", 2048);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_first_bad",
      itens: [
        { titulo: "Empresa", resposta: "Resgate Ltda" },
        { titulo: "Mês", resposta: "Abril" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["id_quebrado_1", "f_valido"] }
      ]
    })
  );

  assert.strictEqual(res.status, "PARCIAL");
  assert.strictEqual(res.qtdArquivos, 1);
  assert.ok(encontrarSubpasta(env, env.formsUploadRoot, "RESGATE LTDA"));
});

// ---------------------------------------------------------------------
// 19. Retry idempotente em moveTo preserva nomeOriginal e evita N+1 em getFilesByName
// ---------------------------------------------------------------------
test("19. Retry após setName + falha em moveTo preserva nomeOriginal e colisões usam cache em memória (sem N+1)", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      MAX_TENTATIVAS_RETRY: 3,
      DELAY_RETRY_MS: 0
    },
    transientMoveFailures: { f_move: 1 } // setName funciona na 1ª, moveTo falha 1x e sucede na 2ª
  });
  env.addUploadedFile("f_move", "folha_pagamento.pdf", 4096);
  env.addUploadedFile("f_dup", "folha_pagamento.pdf", 4096);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_move_retry",
      itens: [
        { titulo: "Empresa", resposta: "Precisa Contabil" },
        { titulo: "Mês", resposta: "Maio" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f_move", "f_dup"] }
      ]
    })
  );

  assert.strictEqual(res.status, "OK");
  assert.strictEqual(env.files.get("f_move")._name, "PRECISA CONTABIL - 05 - MAIO - 2026 - folha_pagamento.pdf");
  assert.strictEqual(env.files.get("f_dup")._name, "PRECISA CONTABIL - 05 - MAIO - 2026 - folha_pagamento (2).pdf");
  // Nome original no e-mail deve continuar sendo "folha_pagamento.pdf", e não o nome prefixado!
  assert.ok(env.sentEmails[0].body.includes("1. folha_pagamento.pdf"));
  assert.ok(!env.sentEmails[0].body.includes("1. PRECISA CONTABIL"));
  // Como pastaDestino.getFiles() existe, getFilesByName não deve ter sido chamado (zero N+1)
  assert.strictEqual(env.getFilesByNameCallCount(), 0);
});

// ---------------------------------------------------------------------
// 20. Idempotência não marca erro de PDF + persistência via PropertiesService
// ---------------------------------------------------------------------
test("20. Falha ao salvar PDF não marca duplicidade; sucesso persiste idempotência mesmo sem CacheService", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      DELAY_RETRY_MS: 0,
      MAX_TENTATIVAS_RETRY: 1
    },
    failCreateFileTimes: 1 // falha a criação do PDF na 1ª execução
  });
  env.addUploadedFile("f1", "darf.pdf", 1024);

  const evento = env.criarEventoFormulario({
    responseId: "resp_pdf_fail_then_ok",
    itens: [
      { titulo: "Empresa", resposta: "Persistente SA" },
      { titulo: "Mês", resposta: "Junho" },
      { titulo: "Ano", resposta: "2026" },
      { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
    ]
  });

  // 1ª execução falha na criação do PDF
  const r1 = env.ctx.aoEnviarFormulario(evento);
  assert.strictEqual(r1.status, "ERRO");

  // 2ª execução com mesmo responseId DEVE ser processada (não marcada como DUPLICADO)
  const r2 = env.ctx.aoEnviarFormulario(evento);
  assert.strictEqual(r2.status, "OK");

  // Simula expiração/eviction total do CacheService -> PropertiesService ainda protege contra duplicidade
  env.cacheStore.clear();
  const r3 = env.ctx.aoEnviarFormulario(evento);
  assert.strictEqual(r3.status, "DUPLICADO");
});

// ---------------------------------------------------------------------
// 21. Competência com ano (12/2025), datas completas, CNPJ, Observações e MAPA_PERGUNTAS
// ---------------------------------------------------------------------
test("21. Extração avançada: Competência com ano, DATE, CNPJ, Observações e MAPA_PERGUNTAS", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      ID_PLANILHA_LOG: "sheet_adv",
      MAPA_PERGUNTAS: {
        EMPRESA: "Identificação do Remetente",
        OBSERVACOES: "Recado livre"
      }
    }
  });
  env.addSpreadsheet("sheet_adv");
  env.addUploadedFile("f1", "sped.txt", 3072);

  // Testa Competência "12/2025" (sem palavra "Ano" no título!) + CNPJ + Recado mapeado
  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_adv_1",
      itens: [
        { titulo: "Identificação do Remetente", resposta: "Nova Era Ltda" },
        { titulo: "CNPJ", resposta: "12345678000199" },
        { titulo: "Competência", resposta: "12/2025" },
        { titulo: "Recado livre", resposta: "Segue movimento corrigido de dezembro." },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );

  assert.strictEqual(res.status, "OK");
  assert.strictEqual(res.empresa, "NOVA ERA LTDA");
  assert.strictEqual(res.cnpj, "12.345.678/0001-99");
  assert.strictEqual(res.mes, "12 - DEZEMBRO");
  assert.strictEqual(res.ano, "2025", "Deveria extrair o ano 2025 embutido no campo Competência");
  assert.strictEqual(res.observacoesCliente, "Segue movimento corrigido de dezembro.");

  // CNPJ e Observações devem aparecer no e-mail e no PDF
  assert.ok(env.sentEmails[0].htmlBody.includes("12.345.678/0001-99"));
  assert.ok(env.sentEmails[0].htmlBody.includes("Segue movimento corrigido de dezembro."));
  const pdf = [...env.files.values()].find(f => f._name.startsWith("PROTOCOLO - "));
  assert.ok(pdf._content.includes("12.345.678/0001-99"));
  assert.ok(pdf._content.includes("Segue movimento corrigido de dezembro."));

  // Valida datas completas em normalizarMes
  assert.strictEqual(env.ctx.normalizarMes("2026-04-15", true), "04 - ABRIL");
  assert.strictEqual(env.ctx.normalizarMes("15/07/2026", true), "07 - JULHO");
});

// ---------------------------------------------------------------------
// 22. ScriptProperties sobrescreve booleanos, números, JSON e marca/saudação dinâmicas
// ---------------------------------------------------------------------
test("22. ScriptProperties sobrescreve booleanos, números, JSON e personaliza marca e saudação", () => {
  const env = criarAmbienteGAS({
    scriptProperties: {
      EMAIL_DESTINO: "contato@escritoriomodelo.com.br",
      NOME_REMETENTE: "Escritório Modelo",
      SAUDACAO_EQUIPE: "Bom dia, time fiscal!",
      PADRONIZAR_MES_NUMERICO: "false",
      ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE: "false",
      MAX_TENTATIVAS_RETRY: "2",
      TAMANHO_MAX_NOME_ARQUIVO: "120",
      MAPA_PERGUNTAS: JSON.stringify({ EMPRESA: "Razão" })
    }
  });
  env.addUploadedFile("f1", "guia.pdf", 1024);

  const cfg = env.ctx.obterConfiguracao();
  assert.strictEqual(cfg.PADRONIZAR_MES_NUMERICO, false);
  assert.strictEqual(cfg.ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE, false);
  assert.strictEqual(cfg.MAX_TENTATIVAS_RETRY, 2);
  assert.strictEqual(cfg.TAMANHO_MAX_NOME_ARQUIVO, 120);
  assert.strictEqual(cfg.MAPA_PERGUNTAS.EMPRESA, "Razão");

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_props_all",
      respondentEmail: "cli@teste.com",
      itens: [
        { titulo: "Razão", resposta: "Cliente X" },
        { titulo: "Mês", resposta: "Abril" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );

  assert.strictEqual(res.status, "OK");
  assert.strictEqual(res.mes, "ABRIL", "PADRONIZAR_MES_NUMERICO=false deveria omitir prefixo numérico");
  assert.ok(env.sentEmails[0].htmlBody.includes("Bom dia, time fiscal!"));
  assert.strictEqual(env.sentEmails[1].attachments, undefined);
  const pdf = [...env.files.values()].find(f => f._name.startsWith("PROTOCOLO - "));
  assert.ok(pdf._content.includes("ESCRITÓRIO MODELO") || pdf._content.includes("ESCRIT"));
  assert.ok(!pdf._content.includes("ASSESSORIA COELHO"), "PDF não deve ter marca antiga hardcoded");
});

// ---------------------------------------------------------------------
// 23. Múltiplos destinatários + CC + falha isolada no e-mail do escritório
// ---------------------------------------------------------------------
test("23. Suporta múltiplos destinatários, CC e isola falha no e-mail do escritório", () => {
  // Parte A: múltiplos destinatários + CC
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "lucio@coelho.com, fiscal@coelho.com",
      EMAIL_COPIA: "dp@coelho.com; contabilidade@coelho.com"
    }
  });
  env.addUploadedFile("f1", "doc.pdf", 1024);

  const r1 = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_multi_mail",
      itens: [
        { titulo: "Empresa", resposta: "Multi Mail SA" },
        { titulo: "Mês", resposta: "Julho" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );

  assert.strictEqual(r1.status, "OK");
  assert.strictEqual(env.sentEmails[0].to, "lucio@coelho.com, fiscal@coelho.com");
  assert.strictEqual(env.sentEmails[0].cc, "dp@coelho.com, contabilidade@coelho.com");

  // Parte B: falha no e-mail do escritório NÃO impede confirmação ao cliente nem log
  const envFailOffice = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "falha@coelho.com",
      ID_PLANILHA_LOG: "sheet_office_fail"
    },
    failMailFor: "falha@coelho.com"
  });
  envFailOffice.addSpreadsheet("sheet_office_fail");
  envFailOffice.addUploadedFile("f2", "doc2.pdf", 1024);

  const r2 = envFailOffice.ctx.aoEnviarFormulario(
    envFailOffice.criarEventoFormulario({
      responseId: "resp_office_fail",
      respondentEmail: "cliente@ok.com",
      itens: [
        { titulo: "Empresa", resposta: "Isolada SA" },
        { titulo: "Mês", resposta: "Julho" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f2"] }
      ]
    })
  );

  assert.strictEqual(r2.status, "PARCIAL");
  assert.strictEqual(envFailOffice.sentEmails.length, 1, "Cliente ainda deve receber confirmação");
  assert.strictEqual(envFailOffice.sentEmails[0].to, "cliente@ok.com");
  assert.strictEqual(envFailOffice.spreadsheets.get("sheet_office_fail").getSheetByName("Registros")._rows[1][8], "PARCIAL");
});

// ---------------------------------------------------------------------
// 24. Truncamento de nomes longos, nomes reservados Windows, logo pesada e log de SEM_ARQUIVOS
// ---------------------------------------------------------------------
test("24. Trunca nomes longos preservando extensão, protege reservados Windows, bloqueia logo pesada e loga SEM_ARQUIVOS", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com",
      ID_LOGO: "logo_grande",
      TAMANHO_MAX_LOGO_BYTES: 100,
      TAMANHO_MAX_NOME_ARQUIVO: 90,
      ID_PLANILHA_LOG: "sheet_limits"
    }
  });
  env.addSpreadsheet("sheet_limits");
  env.addLogoFile("logo_grande", "X".repeat(250), 250);
  env.addUploadedFile("f_long", "relatorio_financeiro_consolidado_muito_extenso_com_varios_detalhes_fiscais_2026.xlsx", 2048);

  // Proteção contra nomes reservados do Windows
  assert.strictEqual(env.ctx.sanitizarNomeArquivo("CON"), "_CON");
  assert.strictEqual(env.ctx.sanitizarNomeArquivo("aux.txt"), "_aux.txt");

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_long_name",
      itens: [
        { titulo: "Empresa", resposta: "Empresa Com Nome Muito Comprido Ltda" },
        { titulo: "Mês", resposta: "Agosto" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f_long"] }
      ]
    })
  );

  assert.strictEqual(res.status, "OK");
  const arq = env.files.get("f_long");
  assert.ok(arq._name.length <= 90, `Nome deveria ter <= 90 chars (teve ${arq._name.length})`);
  assert.ok(arq._name.endsWith(".xlsx"), "Extensão .xlsx deveria ser preservada no truncamento");

  // Logo acima do limite deve usar fallback textual (sem tag <img>)
  const pdf = [...env.files.values()].find(f => f._name.startsWith("PROTOCOLO - "));
  assert.ok(!pdf._content.includes("<img "), "Logo acima do limite não deveria ser embutida");

  // Envio sem arquivos com planilha configurada deve registrar linha SEM_ARQUIVOS
  const resVazio = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_sem_arq_log",
      itens: [
        { titulo: "Empresa", resposta: "Esquecida Ltda" },
        { titulo: "Mês", resposta: "Agosto" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: [] }
      ]
    })
  );
  assert.strictEqual(resVazio.status, "SEM_ARQUIVOS");
  const rows = env.spreadsheets.get("sheet_limits").getSheetByName("Registros")._rows;
  assert.strictEqual(rows[2][8], "SEM_ARQUIVOS");
});

// ---------------------------------------------------------------------
// 25. instalarTrigger() idempotente + verificarConfiguracao() com ScriptApp e cota baixa
// ---------------------------------------------------------------------
test("25. instalarTrigger() é idempotente e verificarConfiguracao() detecta trigger ausente e cota baixa", () => {
  const env = criarAmbienteGAS({
    enableScriptApp: true,
    remainingQuota: 5,
    configOverrides: {
      EMAIL_DESTINO: "equipe@coelho.com"
    }
  });

  const diagAntes = env.ctx.verificarConfiguracao();
  assert.strictEqual(diagAntes.triggerInstalado, false);
  assert.ok(diagAntes.avisos.some(a => a.includes("Gatilho")));
  assert.ok(diagAntes.avisos.some(a => a.includes("Cota diária")));

  const t1 = env.ctx.instalarTrigger();
  const t2 = env.ctx.instalarTrigger();

  assert.strictEqual(t1.criado, true);
  assert.strictEqual(t2.criado, false);
  assert.strictEqual(t2.jaExistia, true);
  assert.strictEqual(env.triggers.length, 1);

  const diagDepois = env.ctx.verificarConfiguracao();
  assert.strictEqual(diagDepois.triggerInstalado, true);
});

// ---------------------------------------------------------------------
// 26. reprocessarRespostaPorId() e reprocessarUltimaResposta()
// ---------------------------------------------------------------------
test("26. Reprocessamento manual ignora idempotência e executa resposta selecionada", () => {
  const env = criarAmbienteGAS({
    configOverrides: { EMAIL_DESTINO: "equipe@coelho.com" }
  });
  env.addUploadedFile("f1", "reproc.pdf", 1024);

  const evento = env.criarEventoFormulario({
    responseId: "resp_reproc_42",
    itens: [
      { titulo: "Empresa", resposta: "Reprocessa Ltda" },
      { titulo: "Mês", resposta: "Setembro" },
      { titulo: "Ano", resposta: "2026" },
      { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
    ]
  });
  env.registerFormResponse(evento);

  // Processamento normal + tentativa duplicada bloqueada
  const r1 = env.ctx.aoEnviarFormulario(evento);
  const rDup = env.ctx.aoEnviarFormulario(evento);
  assert.strictEqual(r1.status, "OK");
  assert.strictEqual(rDup.status, "DUPLICADO");

  // Reprocessamento manual por ID e por última resposta devem funcionar
  const rManual = env.ctx.reprocessarRespostaPorId("resp_reproc_42");
  assert.strictEqual(rManual.status, "OK");
  const rUltima = env.ctx.reprocessarUltimaResposta();
  assert.strictEqual(rUltima.status, "OK");
});

// ---------------------------------------------------------------------
// 27. Relatório de Pendências + Webhook HTTPS + Formatação condicional e RichText na planilha
// ---------------------------------------------------------------------
test("27. Relatório de pendências cruza Clientes x Registros, dispara Webhook e estiliza planilha", () => {
  const env = criarAmbienteGAS({
    configOverrides: {
      EMAIL_DESTINO: "gestor@coelho.com",
      ID_PLANILHA_LOG: "sheet_full",
      WEBHOOK_URL: "https://chat.googleapis.com/v1/spaces/AAA/messages?key=123"
    }
  });

  const ss = env.addSpreadsheet("sheet_full", "Painel Geral");
  const abaClientes = ss.insertSheet("Clientes");
  abaClientes.appendRow(["Empresa", "E-mail", "Ativo"]);
  abaClientes.appendRow(["Alpha Comércio", "alpha@cli.com", "SIM"]);
  abaClientes.appendRow(["Beta Indústria", "beta@cli.com", "SIM"]);
  abaClientes.appendRow(["Gama Inativa", "gama@cli.com", "NAO"]);

  env.addUploadedFile("f1", "extrato.pdf", 2048);

  const res = env.ctx.aoEnviarFormulario(
    env.criarEventoFormulario({
      responseId: "resp_webhook_sheet",
      itens: [
        { titulo: "Empresa", resposta: "Alpha Comércio" },
        { titulo: "Mês", resposta: "Outubro" },
        { titulo: "Ano", resposta: "2026" },
        { titulo: "Upload", tipo: "FILE_UPLOAD", resposta: ["f1"] }
      ]
    })
  );

  assert.strictEqual(res.status, "OK");
  assert.strictEqual(env.webhookCalls.length, 1);
  assert.strictEqual(env.webhookCalls[0].url, "https://chat.googleapis.com/v1/spaces/AAA/messages?key=123");
  assert.ok(JSON.parse(env.webhookCalls[0].params.payload).text.includes("ALPHA COMERCIO"));

  // Verifica formatação condicional e RichText links aplicados na aba Registros
  const abaLog = ss.getSheetByName("Registros");
  assert.strictEqual(abaLog.getConditionalFormatRules().length, 4);
  assert.strictEqual(abaLog._richText["2:10"].text, "Abrir Pasta");
  assert.strictEqual(abaLog._richText["2:10"].linkUrl, res.linkPasta);
  assert.strictEqual(abaLog._richText["2:11"].text, "Abrir Protocolo");
  assert.strictEqual(abaLog._richText["2:11"].linkUrl, res.linkProtocolo);

  // Gera relatório de pendências para 10/2026 -> Alpha entregue, Beta pendente, Gama ignorada (inativa)
  const rel = env.ctx.enviarRelatorioPendencias("Outubro", "2026");
  assert.strictEqual(rel.competencia, "10 - OUTUBRO/2026");
  assert.strictEqual(rel.totalClientes, 2);
  assert.deepStrictEqual(Array.from(rel.entregues), ["Alpha Comércio"]);
  assert.deepStrictEqual(Array.from(rel.pendentes), ["Beta Indústria"]);

  const ultimoEmail = env.sentEmails[env.sentEmails.length - 1];
  assert.ok(ultimoEmail.subject.includes("1 pendente(s)"));
  assert.ok(ultimoEmail.htmlBody.includes("Beta Indústria"));
});

// =====================================================================
//  EXECUÇÃO
// =====================================================================
let passou = 0;
let falhou = 0;

console.log("\n=== EXECUTANDO TESTES REAIS EM codigo.gs ===\n");

for (const t of testes) {
  try {
    t.fn();
    passou++;
    console.log(`  [PASS] ${t.nome}`);
  } catch (err) {
    falhou++;
    console.error(`  [FAIL] ${t.nome}`);
    console.error(`         ${err.stack || err.message}`);
  }
}

console.log(`\n=== RESUMO: ${passou} passaram, ${falhou} falharam (total: ${testes.length}) ===\n`);
if (falhou > 0) {
  process.exit(1);
}
