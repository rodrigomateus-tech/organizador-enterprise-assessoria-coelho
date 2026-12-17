<div style="display: inline-block;">
  <img src="https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black" alt="JavaScript Badge" />
  <img src="https://img.shields.io/badge/Google_Apps_Script-4285F4?style=for-the-badge&logo=google&logoColor=white" alt="Google Apps Script Badge" />
  <img src="https://img.shields.io/badge/Google_Drive-4285F4?style=for-the-badge&logo=googledrive&logoColor=white" alt="Google Drive Badge" />
  <img src="https://img.shields.io/badge/Gmail-D14836?style=for-the-badge&logo=gmail&logoColor=white" alt="Gmail Badge" />
</div>

# Organizador Enterprise 6.0 - Assessoria Coelho
Sistema de automação para recebimento, organização e
protocolização de documentos contábeis de clientes,
desenvolvido e implantado em ambiente de produção real.

A versão **6.0** consolida o projeto para operação enterprise com idempotência em
duas camadas (`CacheService` + histórico persistente em `PropertiesService`),
resolução resiliente de pasta raiz, retry idempotente no Drive e no Sheets,
detecção de colisões em memória sem chamadas N+1, truncamento seguro de nomes
longos, extração de `CNPJ`, `Observações`, `Competência` com ano e campos de data,
múltiplos destinatários/CC, notificação via Webhook, formatação condicional e links
clicáveis na planilha, utilitários de instalação de gatilho, reprocessamento manual
e relatório de pendências, além de manifesto `appsscript.json`, CI no GitHub Actions
e **27 testes automatizados**.

## Problema resolvido
A Assessoria Coelho recebia documentos contábeis de
múltiplos clientes de forma desorganizada - por e-mail,
WhatsApp e outros canais - sem padronização de nomenclatura,
sem confirmação de recebimento e sem rastreabilidade.
O sistema eliminou esse processo manual, automatizando
100% do fluxo desde o recebimento até a confirmação e o
controle de pendências mensais.

## Como funciona
```
Cliente preenche o formulário
        ↓
Trigger dispara automaticamente (aoEnviarFormulario)
        ↓
LockService + idempotência em 2 camadas (CacheService + PropertiesService)
        ↓
Extrai empresa, CNPJ, mês/ano (ou data/competência), e-mail, observações e uploads
        ↓
Cria/reutiliza estrutura cronológica com retry: /EMPRESA/ANO/MM - MÊS/
        ↓
Sanitiza, trunca e renomeia arquivos (cache de colisões O(1) + retry idempotente):
  EMPRESA - MM - MÊS - ANO - nome_original
        ↓
Gera PDF de protocolo com nº único, logo validada/em cache e tabela de documentos
        ↓
Envia e-mail HTML para a equipe (múltiplos destinatários + CC) e Webhook opcional
        ↓
Envia confirmação HTML ao cliente com o PDF de protocolo anexado
        ↓
Registra na planilha de log (OK / PARCIAL / ERRO / SEM_ARQUIVOS) com RichText e cores
```

## Funcionalidades
- Formulário com identidade visual corporativa e instruções detalhadas para o cliente
- Planilha-modelo padronizada (preto e dourado da marca) para o cliente preencher as contas pagas
- Organização automática em hierarquia cronológica por empresa, ano e mês (`01 - JANEIRO` a `12 - DEZEMBRO`)
- Suporte a **múltiplos campos de upload** sem sobrescrita, deduplicação de IDs e fallback resiliente para obtenção da pasta raiz
- Extração segura de perguntas com suporte a `MAPA_PERGUNTAS` explícito, `CNPJ`, `Observações do Cliente`, campo `"Competência"` com ano embutido (`12/2025`) e datas completas (`YYYY-MM-DD` / `DD/MM/YYYY`)
- Leitura automática de e-mail via campo do formulário ou coleta nativa do Google Forms (`getRespondentEmail`)
- Renomeação padronizada em lote com sanitização de caracteres inválidos/reservados do Windows (`CON`, `AUX`, `\ / : * ? " < > |`), truncamento preservando extensão (`TAMANHO_MAX_NOME_ARQUIVO`) e resolução de colisões em memória sem N+1 no Drive
- Geração de **protocolo único em PDF** (`AC-YYYYMMDD-HHmmss-XXXX`) com validação de tamanho máximo da logo, cache (`CacheService`), fallback visual dinâmico com `NOME_REMETENTE`, tabela de documentos e tamanhos formatados
- Notificação corporativa em **HTML + texto simples** para a equipe (com suporte a múltiplos destinatários, `EMAIL_COPIA` em CC e `SAUDACAO_EQUIPE` configurável)
- Notificação opcional em tempo real via **Webhook HTTPS** (Google Chat, Slack, Microsoft Teams ou Make)
- Confirmação automática em **HTML** para o cliente com o **PDF do protocolo anexado**
- Uso unificado de `MailApp` e manifesto `appsscript.json` com escopos OAuth explícitos
- Proteção de segurança contra **HTML Injection (XSS)** no PDF/e-mails e **Formula Injection** na planilha
- Controle de concorrência (`LockService` com `tryLock`) e **idempotência em duas camadas** (`CacheService` + `PropertiesService` por 30 dias), gravada somente após o salvamento do PDF
- **Retry idempotente com backoff exponencial** em operações do Drive e Sheets, com isolamento de falhas parciais (`PARCIAL`)
- Painel/planilha de log com 12 colunas, cabeçalho corporativo congelado, **formatação condicional por status** (`OK`, `PARCIAL`, `ERRO`, `SEM_ARQUIVOS`) e **links clicáveis (`RichTextValue`)**
- Alertas detalhados de erro por e-mail ao administrador (com contexto completo e stack trace)
- Suporte completo a `PropertiesService` (`ScriptProperties`) sobrescrevendo textos, booleanos, números e JSON (`MAPA_PERGUNTAS`)
- Utilitários operacionais prontos para uso no editor do Apps Script:
  - `verificarConfiguracao()` — valida e-mails, webhook, logo/tamanho, pasta raiz, planilha, gatilho instalado e cota diária
  - `instalarTrigger()` — cria o acionador `"Ao enviar formulário"` de forma idempotente
  - `reprocessarRespostaPorId(responseId)` e `reprocessarUltimaResposta()` — reprocessamento em 1 clique ignorando idempotência
  - `enviarRelatorioPendencias(mes, ano)` — cruza a aba `Clientes` com `Registros` e envia resumo de entregas e pendências

## Tecnologias
- Google Apps Script (JavaScript V8) + manifesto `appsscript.json` (compatível com `clasp`)
- Google Forms (coleta de dados, e-mail nativo e múltiplos uploads)
- Google Drive API (organização de pastas e arquivos)
- Google Sheets API (painel de log com formatação condicional, RichText e controle de clientes)
- MailApp e UrlFetchApp (notificações HTML, confirmações com anexo, alertas e webhooks)
- HTML/CSS + `Utilities.newBlob` (geração do protocolo em PDF)
- LockService, CacheService, PropertiesService e ScriptApp
- GitHub Actions (CI automático em Node.js 20 e 22)

## Resultado em produção
- Implantado na Assessoria Coelho em abril de 2026
- 5 execuções concluídas com sucesso nos primeiros dias
- Tempo médio de execução: ~8 segundos por envio
- Eliminou processo manual de triagem e organização
  de documentos de clientes

## Screenshots
### Formulário do cliente
![Formulário](screenshots/formulario.png)
### E-mail automático gerado
![Email](screenshots/email.png)
### Protocolo PDF gerado
![Protocolo](screenshots/protocolo.png)
### Estrutura de pastas no Drive
![Drive](screenshots/drive-pastas.png)
### Log de execuções no Apps Script
![Execuções](screenshots/execucoes.png)

## Como replicar
1. Crie um Google Form com os campos:
   - Nome da Empresa (texto)
   - CNPJ (opcional)
   - Mês de Referência (lista) e Ano de Referência (lista) — ou campo combinado `Competência` / `Mês/Ano` / Data
   - E-mail (opcional, ou habilite a coleta nativa de e-mails do formulário)
   - Observações (opcional)
   - Anexar Documentos (um ou mais campos de upload de arquivo)
2. Abra o Apps Script vinculado ao formulário (`Extensões → Apps Script`) ou faça push com `clasp` (usando `codigo.gs`, `appsscript.json` e `.claspignore`).
3. Configure os parâmetros no bloco `CONFIG` ou em **Configurações do projeto → Propriedades do script** (`ScriptProperties`):
   - `EMAIL_DESTINO` — um ou mais e-mails separados por vírgula que recebem as notificações
   - `EMAIL_COPIA` — e-mails em cópia (CC), separados por vírgula (opcional)
   - `EMAIL_ALERTA_ERRO` — e-mail(s) para alertas de falha (opcional; padrão usa `EMAIL_DESTINO`)
   - `EMAIL_RESPOSTA` — endereço `reply-to` no e-mail ao cliente (opcional)
   - `NOME_REMETENTE` / `SAUDACAO_EQUIPE` — nome da marca no PDF/e-mails e saudação interna
   - `ID_LOGO` — ID do arquivo de logo no Google Drive (opcional; limite padrão de 500 KB)
   - `ID_PASTA_RAIZ` — ID da pasta raiz de destino no Drive (opcional; se vazio, usa a pasta do upload)
   - `ID_PLANILHA_LOG` — ID da planilha de log/painel (opcional)
   - `WEBHOOK_URL` — URL HTTPS de webhook para alertas em Google Chat/Slack/Teams (opcional)
   - `MAPA_PERGUNTAS` — JSON opcional para mapear títulos customizados de perguntas
4. Execute `instalarTrigger()` no editor do Apps Script para criar automaticamente o gatilho `"Ao enviar formulário"`.
5. Execute `verificarConfiguracao()` para validar permissões, IDs, logo, trigger e cota diária de e-mail.
6. *(Opcional)* Crie uma aba `Clientes` na planilha de log (colunas: `Empresa`, `E-mail`, `Ativo`) e agende um acionador semanal/mensal para `enviarRelatorioPendencias`.

## Testes automatizados
O repositório inclui a suíte `tests/codigo.test.js` (zero dependências externas), que carrega `codigo.gs` integralmente no motor V8 com simulação fiel das APIs do Google Apps Script e valida **27 cenários** (fluxo completo, múltiplos uploads, e-mail nativo, perguntas distratoras, fallback de pasta raiz, retry idempotente em `moveTo`, ausência de N+1, idempotência em 2 camadas, `Competência` com ano, datas, `CNPJ`, `Observações`, `MAPA_PERGUNTAS`, múltiplos destinatários/CC, truncamento de nomes longos, logo pesada, `SEM_ARQUIVOS`, `instalarTrigger`, reprocessamento manual, relatório de pendências, webhook e formatação da planilha).

Para executar localmente com Node.js:
```bash
npm test
# ou diretamente:
node tests/codigo.test.js
```

## Autor
Desenvolvido por Rodrigo Mateus Silva
[linkedin.com/in/rodrigo-mateus-ti](https://linkedin.com/in/rodrigo-mateus-ti)
