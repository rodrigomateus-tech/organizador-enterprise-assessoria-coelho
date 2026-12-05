<div style="display: inline-block;">
  <img src="https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black" alt="JavaScript Badge" />
  <img src="https://img.shields.io/badge/Google_Apps_Script-4285F4?style=for-the-badge&logo=google&logoColor=white" alt="Google Apps Script Badge" />
  <img src="https://img.shields.io/badge/Google_Drive-4285F4?style=for-the-badge&logo=googledrive&logoColor=white" alt="Google Drive Badge" />
  <img src="https://img.shields.io/badge/Gmail-D14836?style=for-the-badge&logo=gmail&logoColor=white" alt="Gmail Badge" />
</div>

# Organizador Enterprise 5.0 - Assessoria Coelho
Sistema de automação para recebimento, organização e
protocolização de documentos contábeis de clientes,
desenvolvido e implantado em ambiente de produção real.

A versão **5.0** eleva a confiabilidade, segurança e rastreabilidade do sistema
com protocolos únicos por envio, idempotência contra disparos duplicados,
ordenação cronológica de meses, retry automático em falhas do Drive,
isolamento de falhas parciais, e-mails corporativos em HTML com PDF anexado ao
cliente, menor escopo de permissões (`MailApp`), suporte a `ScriptProperties`
e suíte automatizada de testes.

## Problema resolvido
A Assessoria Coelho recebia documentos contábeis de
múltiplos clientes de forma desorganizada - por e-mail,
WhatsApp e outros canais - sem padronização de nomenclatura,
sem confirmação de recebimento e sem rastreabilidade.
O sistema eliminou esse processo manual, automatizando
100% do fluxo desde o recebimento até a confirmação.

## Como funciona
```
Cliente preenche o formulário
        ↓
Trigger dispara automaticamente (aoEnviarFormulario)
        ↓
LockService + verificação de idempotência (evita duplicidades)
        ↓
Script extrai empresa, mês/ano, e-mail (campo ou nativo) e múltiplos uploads
        ↓
Cria/reutiliza estrutura cronológica: /EMPRESA/ANO/MM - MÊS/
        ↓
Sanitiza e renomeia arquivos (com retry e prevenção de colisões):
  EMPRESA - MM - MÊS - ANO - nome_original
        ↓
Gera PDF de protocolo com nº único, logo em cache e tabela de documentos/tamanhos
        ↓
Envia e-mail HTML para a equipe (link da pasta + link do protocolo)
        ↓
Envia confirmação HTML ao cliente com o PDF de protocolo anexado
        ↓
Registra na planilha de log (OK / PARCIAL / ERRO) com proteção de fórmulas
```

## Funcionalidades
- Formulário com identidade visual corporativa e instruções detalhadas para o cliente
- Planilha-modelo padronizada (preto e dourado da marca) para o cliente preencher as contas pagas
- Organização automática em hierarquia cronológica por empresa, ano e mês (`01 - JANEIRO` a `12 - DEZEMBRO`)
- Suporte a **múltiplos campos de upload** sem sobrescrita e deduplicação automática de IDs
- Correspondência segura das perguntas do formulário (evita falsos positivos como `"Plano"` ou `"CNPJ da Empresa"`) e suporte a campo combinado `"Mês/Ano"`
- Leitura automática de e-mail via campo do formulário ou coleta nativa do Google Forms (`getRespondentEmail`)
- Renomeação padronizada em lote com sanitização de caracteres inválidos para Windows/macOS (`\ / : * ? " < > |`) e resolução automática de colisões (`(2)`, `(3)`)
- Geração de **protocolo único em PDF** (`AC-YYYYMMDD-HHmmss-XXXX`) com logo em cache (`CacheService`), fallback visual em texto quando sem logo, tabela de documentos e tamanhos formatados
- Notificação corporativa em **HTML + texto simples** para a equipe com links diretos da pasta e do protocolo
- Confirmação automática em **HTML** para o cliente com o **PDF do protocolo anexado**
- Uso unificado de `MailApp` (reduz escopo OAuth, eliminando dependência de `GmailApp`)
- Proteção de segurança contra **HTML Injection (XSS)** no PDF/e-mails e **Formula Injection** na planilha
- Controle de concorrência (`LockService` com `tryLock`) e **idempotência** contra disparos duplicados do trigger (`CacheService` por `responseId`)
- **Retry com backoff exponencial** em falhas transitórias do Drive e **isolamento de falhas parciais** (status `PARCIAL`)
- Painel/planilha de log com 12 colunas, cabeçalho corporativo formatado/congelado e registro de `OK`, `PARCIAL` e `ERRO`
- Alertas detalhados de erro por e-mail ao administrador (com contexto do envio e stack trace)
- Suporte opcional a `PropertiesService` (`ScriptProperties`) e pasta raiz customizada (`ID_PASTA_RAIZ`)
- Função utilitária `verificarConfiguracao()` para diagnóstico rápido diretamente no editor do Apps Script

## Tecnologias
- Google Apps Script (JavaScript V8)
- Google Forms (coleta de dados, e-mail nativo e múltiplos uploads)
- Google Drive API (organização de pastas e arquivos)
- Google Sheets API (planilha de log / painel de envios)
- MailApp (envio unificado de notificações HTML, confirmações com anexo e alertas)
- HTML/CSS + `Utilities.newBlob` (geração do protocolo em PDF)
- LockService, CacheService e PropertiesService (concorrência, idempotência, cache e segredos)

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
   - Mês de Referência (lista)
   - Ano de Referência (lista) — ou um campo combinado `Mês/Ano de Referência`
   - E-mail (opcional, ou habilite a coleta nativa de e-mails do formulário)
   - Anexar Documentos (um ou mais campos de upload de arquivo)
2. Abra o Apps Script vinculado ao formulário
   (Extensões → Apps Script)
3. Cole o conteúdo de `codigo.gs`
4. Configure os parâmetros no bloco `CONFIG` (ou, preferencialmente, em **Configurações do projeto → Propriedades do script**):
   - `EMAIL_DESTINO` — e-mail que recebe as notificações do escritório
   - `EMAIL_ALERTA_ERRO` — e-mail para alertas de falha (opcional; padrão usa `EMAIL_DESTINO`)
   - `EMAIL_RESPOSTA` — endereço `reply-to` no e-mail ao cliente (opcional)
   - `ID_LOGO` — ID do arquivo de logo no Google Drive (opcional; se vazio, usa cabeçalho de texto)
   - `ID_PASTA_RAIZ` — ID da pasta raiz de destino no Drive (opcional; se vazio, usa a pasta do upload)
   - `ID_PLANILHA_LOG` — ID da planilha de log/painel (opcional)
   - `PADRONIZAR_MES_NUMERICO` — `true` para pastas `01 - JANEIRO`..`12 - DEZEMBRO` (padrão)
   - `ANEXAR_PROTOCOLO_NO_EMAIL_CLIENTE` — `true` para anexar o PDF no e-mail do cliente (padrão)
5. Execute a função `verificarConfiguracao` no editor do Apps Script para validar permissões, IDs configurados e cota diária de e-mail
6. Configure o trigger:
   - Acionadores → Adicionar acionador
   - Função: `aoEnviarFormulario`
   - Evento: "Ao enviar formulário"
7. Autorize as permissões necessárias e implante

## Testes automatizados
O repositório inclui a suíte `tests/codigo.test.js` (zero dependências externas), que carrega `codigo.gs` integralmente no motor V8 com simulação das APIs do Google Apps Script e valida **17 cenários** (fluxo completo, múltiplos uploads, coleta nativa de e-mail, perguntas distratoras, idempotência, colisões de nomes, XSS/Formula Injection, cache de logo, retry com backoff, falhas parciais/fatais, `ScriptProperties` e `verificarConfiguracao`).

Para executar localmente com Node.js:
```bash
node tests/codigo.test.js
```

## Autor
Desenvolvido por Rodrigo Mateus Silva
[linkedin.com/in/rodrigo-mateus-ti](https://linkedin.com/in/rodrigo-mateus-ti)
