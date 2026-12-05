/**
 * Suíte de testes reais de execução para codigo.gs (Organizador Enterprise 5.0).
 *
 * Carrega o arquivo codigo.gs integralmente dentro de um contexto V8 (Node vm)
 * com um simulador fiel das APIs do Google Apps Script (DriveApp, SpreadsheetApp,
 * MailApp, FormApp, LockService, Utilities, CacheService, PropertiesService).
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
  const sleepCalls = [];
  const logs = [];
  const errors = [];

  const fileGetCounters = new Map();
  const transientFailures = new Map(Object.entries(opcoes.transientFailures || {}));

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
        const matches = folder._fileIds
          .map(fid => files.get(fid))
          .filter(f => f && f._name === name);
        return criarIterator(matches);
      },
      getFiles: () => criarIterator(folder._fileIds.map(fid => files.get(fid)).filter(Boolean)),
      createFile: blob => {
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
    let frozenRows = 0;

    return {
      _name: nome,
      _rows: rows,
      _styles: styles,
      getFrozenRows: () => frozenRows,
      setFrozenRows: n => {
        frozenRows = n;
      },
      getLastRow: () => rows.length,
      appendRow: row => {
        rows.push(row.slice());
      },
      getRange: (r, c, numR, numC) => {
        const key = `${r}:${c}:${numR}:${numC}`;
        styles[key] = styles[key] || {};
        return {
          setFontWeight: v => { styles[key].fontWeight = v; },
          setBackground: v => { styles[key].background = v; },
          setFontColor: v => { styles[key].fontColor = v; }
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
        FILE_UPLOAD: "FILE_UPLOAD"
      }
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
      }
    },
    MailApp: {
      sendEmail: (...args) => {
        if (opcoes.failMailFor && args[0] && args[0].to === opcoes.failMailFor) {
          throw new Error(`Falha simulada ao enviar e-mail para ${args[0].to}`);
        }
        if (typeof args[0] === "object") {
          sentEmails.push(args[0]);
        } else {
          sentEmails.push({ to: args[0], subject: args[1], body: args[2] });
        }
      },
      getRemainingDailyQuota: () => 95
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
        getProperties: () => Object.fromEntries(propsStore.entries())
      })
    }
  };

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
    sleepCalls,
    logs,
    errors,
    lockState,
    fileGetCounters,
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
    addLogoFile: (id, content = "PNGDATA") => {
      const f = criarFileObj(id, "logo.png", "drive_root", content.length, content, "image/png");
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
