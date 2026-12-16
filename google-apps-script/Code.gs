/**
 * ============================================================================
 * PONTE SEGURA GOOGLE DRIVE <-> GITHUB PAGES (ACERVO DIGITAL SIAFI — BCMS)
 * ============================================================================
 *
 * Como implantar (2 minutos):
 * 1. Abra https://script.google.com com a conta dona da pasta no Google Drive.
 * 2. Crie um novo projeto e cole todo este código em `Código.gs` (Code.gs).
 * 3. Em "Configurações do projeto" -> "Propriedades do script", adicione:
 *      - ROOT_FOLDER_ID : ID da pasta `Acervo-Empenhos-BCMS-2026` (ou 2027) no Google Drive
 *      - ACCESS_TOKEN   : senha/token secreto forte escolhido por você
 *    (Ou preencha `configurarInicial()` abaixo, rode uma única vez e apague os valores.)
 * 4. Clique em "Implantar" -> "Nova implantação" -> "App da Web":
 *      - Executar como: "Eu"
 *      - Quem pode acessar: "Qualquer pessoa"
 *    (Nenhum dado é exposto publicamente: toda ação exige `ACCESS_TOKEN` via POST.)
 * 5. Copie a URL `/exec` gerada e informe na tela de conexão do GitHub Pages.
 */

var ALLOWED_SUBFOLDERS = [
  "Empenhos",
  "Empenhos GVA",
  "Notas de Crédito",
  "Certidoes",
  "Certidões",
  "REQUISICOES_REFORCO_ANULACAO_2026",
  "REQUISICOES_REFORCO_ANULACAO_2027",
  "PROCESSOS ESCANEADOS 2026",
  "PROCESSOS ESCANEADOS 2027",
  "PROCESSOS MONTADOS 2026",
  "PROCESSOS MONTADOS 2027"
];

var DB_FILENAME = "banco_consulta_bcms.json";
var MAP_FILENAME = "drive_file_map.json";
var MAP_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas
var MAX_BASE64_BYTES = 15 * 1024 * 1024;   // 15 MB

/**
 * Opcional: preencha temporariamente e execute 1 vez para gravar as propriedades.
 * Depois de executar, limpe os valores antes de salvar.
 */
function configurarInicial() {
  var props = PropertiesService.getScriptProperties();
  props.setProperties({
    ROOT_FOLDER_ID: "COLE_AQUI_O_ID_DA_PASTA_Acervo-Empenhos-BCMS-2026",
    ACCESS_TOKEN: "COLE_AQUI_UM_TOKEN_SECRETO_FORTE"
  });
}

function doGet() {
  return jsonOut_({
    ok: true,
    service: "BCMS Acervo Drive Bridge",
    version: "1.5.0",
    capabilities: { uploadCertidao: true, uploadRequisicao: true, saveProcesso: true },
    hint: "Use POST JSON (Content-Type: text/plain) com action e token."
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ ok: false, error: "Corpo da requisição vazio." });
    }
    var req = JSON.parse(e.postData.contents);
    var props = PropertiesService.getScriptProperties();
    var expectedToken = props.getProperty("ACCESS_TOKEN") || "";
    var rootFolderId = props.getProperty("ROOT_FOLDER_ID") || "";

    if (!expectedToken || !rootFolderId) {
      return jsonOut_({
        ok: false,
        error: "Propriedades ROOT_FOLDER_ID ou ACCESS_TOKEN não configuradas no Apps Script."
      });
    }

    if (!timingSafeEqual_(String(req.token || ""), expectedToken)) {
      return jsonOut_({ ok: false, error: "Token de acesso inválido." });
    }

    var action = String(req.action || "ping");
    var rootFolder = DriveApp.getFolderById(rootFolderId);

    if (action === "ping") {
      var dbFile = findSingleFile_(rootFolder, DB_FILENAME);
      var mapObj = loadOrBuildMap_(rootFolder, false);
      return jsonOut_({
        ok: true,
        pasta: rootFolder.getName(),
        tem_banco: Boolean(dbFile),
        atualizado_em: dbFile ? dbFile.getLastUpdated().toISOString() : null,
        arquivos_mapeados: Object.keys(mapObj.files || {}).length,
        capabilities: { uploadCertidao: true, uploadRequisicao: true, saveProcesso: true }
      });
    }

    if (action === "database") {
      var db = findSingleFile_(rootFolder, DB_FILENAME);
      if (!db) {
        return jsonOut_({
          ok: false,
          error: "Arquivo " + DB_FILENAME + " não encontrado na pasta raiz do Drive."
        });
      }
      var databaseJson = JSON.parse(db.getBlob().getDataAsString("UTF-8"));
      var restrictedMap = buildRestrictedMap_(databaseJson);
      var mapData = loadOrBuildMap_(rootFolder, Boolean(req.forceRefresh));
      var safeFileMap = filterSafeFileMap_(mapData.files || {}, restrictedMap);
      return jsonOut_({
        ok: true,
        pasta: rootFolder.getName(),
        atualizado_em: db.getLastUpdated().toISOString(),
        database: databaseJson,
        fileMap: safeFileMap,
        mapUpdatedAt: mapData.updatedAt,
        capabilities: { uploadCertidao: true, uploadRequisicao: true, saveProcesso: true }
      });
    }

    if (action === "rebuild_map") {
      var rebuilt = loadOrBuildMap_(rootFolder, true);
      return jsonOut_({
        ok: true,
        arquivos_mapeados: Object.keys(rebuilt.files || {}).length,
        mapUpdatedAt: rebuilt.updatedAt
      });
    }

    if (action === "pdf") {
      var mapStore = loadOrBuildMap_(rootFolder, false);
      var relPath = String(req.relativePath || "").replace(/^\/+/, "");
      var targetId = String(req.fileId || "");

      var resolved = resolveAuthorizedEntry_(mapStore.files || {}, relPath, targetId);
      if (!resolved) {
        mapStore = loadOrBuildMap_(rootFolder, true);
        resolved = resolveAuthorizedEntry_(mapStore.files || {}, relPath, targetId);
      }
      if (!resolved) {
        return jsonOut_({
          ok: false,
          error: "Documento não encontrado ou fora das pastas autorizadas do acervo."
        });
      }

      var dbForCheck = findSingleFile_(rootFolder, DB_FILENAME);
      var restrictedSet = {};
      if (dbForCheck) {
        var dbJsonCheck = JSON.parse(dbForCheck.getBlob().getDataAsString("UTF-8"));
        restrictedSet = buildRestrictedMap_(dbJsonCheck);
      }
      if (isRestrictedPdf_(resolved.relPath, resolved.relPath.split("/").pop(), restrictedSet)) {
        return jsonOut_({
          ok: false,
          error: "Documento restrito pela LGPD (pagamento direto a militar)."
        });
      }

      var entry = resolved.entry;
      var file = DriveApp.getFileById(entry.id);
      if (isRestrictedPdf_(resolved.relPath, file.getName(), restrictedSet)) {
        return jsonOut_({
          ok: false,
          error: "Documento restrito pela LGPD (pagamento direto a militar)."
        });
      }
      var size = file.getSize();
      if (size > MAX_BASE64_BYTES) {
        return jsonOut_({
          ok: true,
          mode: "drive_link",
          fileId: entry.id,
          name: file.getName(),
          size: size,
          previewUrl: "https://drive.google.com/file/d/" + entry.id + "/view",
          downloadUrl: "https://drive.google.com/uc?export=download&id=" + entry.id
        });
      }

      var blob = file.getBlob();
      return jsonOut_({
        ok: true,
        mode: "base64",
        fileId: entry.id,
        name: file.getName(),
        mimeType: "application/pdf",
        size: size,
        data: Utilities.base64Encode(blob.getBytes())
      });
    }

    if (action === "upload_certidao") {
      return jsonOut_(handleUploadCertidao_(rootFolder, req));
    }

    if (action === "upload_requisicao") {
      return jsonOut_(handleUploadRequisicao_(rootFolder, req));
    }

    if (action === "save_processo") {
      return jsonOut_(handleSaveProcesso_(rootFolder, req));
    }

    return jsonOut_({ ok: false, error: "Ação desconhecida: " + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function handleUploadCertidao_(rootFolder, req) {
  var cnpj = String(req.cnpj || "").replace(/\D/g, "");
  if (!/^\d{14}$/.test(cnpj)) {
    return { ok: false, error: "CNPJ inválido (deve ter 14 dígitos)." };
  }
  var safeName = sanitizePdfFilename_(req.fileName);
  if (!safeName) {
    return { ok: false, error: "Nome de arquivo PDF inválido." };
  }
  var bytes = decodeAndValidatePdfBase64_(req.dataBase64);

  var certRoot = getOrCreateSubfolder_(rootFolder, "Certidoes");
  var targetFolder = findFolderByPrefix_(certRoot, cnpj + " - ");
  if (!targetFolder) {
    var razao = sanitizeFolderTitle_(req.razaoSocial || "FORNECEDOR");
    targetFolder = certRoot.createFolder(cnpj + " - " + razao);
  }

  var existing = findSingleFile_(targetFolder, safeName);
  var relPath = "Certidoes/" + targetFolder.getName() + "/" + safeName;
  if (existing) {
    upsertMapEntry_(rootFolder, relPath, existing.getId(), existing.getSize());
    return {
      ok: true,
      alreadyExists: true,
      fileId: existing.getId(),
      relativePath: relPath,
      name: existing.getName(),
      size: existing.getSize()
    };
  }

  var blob = Utilities.newBlob(bytes, "application/pdf", safeName);
  var created = targetFolder.createFile(blob);
  upsertMapEntry_(rootFolder, relPath, created.getId(), bytes.length);
  return {
    ok: true,
    alreadyExists: false,
    fileId: created.getId(),
    relativePath: relPath,
    name: created.getName(),
    size: bytes.length
  };
}

function handleUploadRequisicao_(rootFolder, req) {
  var safeName = sanitizePdfFilename_(req.fileName);
  if (!safeName) {
    return { ok: false, error: "Nome de arquivo PDF inválido." };
  }
  var bytes = decodeAndValidatePdfBase64_(req.dataBase64);

  var reUgNe = /(160329|167329)_(\d{4}NE\d{6})/i;
  var ugNorm = String(req.ug || "").trim();
  if (!/^(160329|167329)$/.test(ugNorm)) {
    var mFn = safeName.match(reUgNe);
    if (mFn) ugNorm = mFn[1];
  }
  var neList = Array.isArray(req.neChaves) ? req.neChaves : [];
  if (!/^(160329|167329)$/.test(ugNorm)) {
    for (var i = 0; i < neList.length; i++) {
      var mIt = String(neList[i] || "").match(reUgNe);
      if (mIt) {
        ugNorm = mIt[1];
        break;
      }
    }
  }
  if (!/^(160329|167329)$/.test(ugNorm)) {
    return { ok: false, error: "UG inválida para requisição (esperado 160329 ou 167329)." };
  }

  var nesNorm = [];
  for (var j = 0; j < neList.length; j++) {
    var mNe = String(neList[j] || "").toUpperCase().match(/(\d{4}NE\d{6})/);
    if (mNe) {
      var chave = ugNorm + "_" + mNe[1];
      if (nesNorm.indexOf(chave) === -1) nesNorm.push(chave);
    }
  }
  if (!nesNorm.length) {
    var mFn2 = safeName.match(reUgNe);
    if (mFn2) nesNorm.push(mFn2[1] + "_" + mFn2[2].toUpperCase());
  }

  var tipoRaw = String(req.tipoDiex || "REQUISICAO").trim().toUpperCase();
  var subMap = {
    REQUISICAO: { pasta: "REQUISICOES_INICIAIS", prefixo: "Requisicao_Inicial" },
    REFORCO: { pasta: "REFORCOS", prefixo: "Reforco" },
    ANULACAO: { pasta: "ANULACOES", prefixo: "Anulacao" }
  };
  var tipoCfg = subMap[tipoRaw] || subMap.REQUISICAO;

  var mAno = String(rootFolder.getName() || "").match(/(20\d{2})/);
  var ano = mAno ? mAno[1] : "2026";
  var reqBaseName = "REQUISICOES_REFORCO_ANULACAO_" + ano;
  var reqBaseFolder = getOrCreateSubfolder_(rootFolder, reqBaseName);
  var iniciaisFolder = getOrCreateSubfolder_(reqBaseFolder, tipoCfg.pasta);

  var baseName;
  if (reUgNe.test(safeName)) {
    baseName = safeName;
  } else if (nesNorm.length) {
    var primeiraNe = nesNorm[0].split("_")[1];
    var sufixo = nesNorm.length > 1 ? "_+" + (nesNorm.length - 1) + "NEs" : "";
    baseName = tipoCfg.prefixo + "_" + ugNorm + "_" + primeiraNe + sufixo + ".pdf";
  } else {
    var stemLimpo = safeName.replace(/\.pdf$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 40) || "Doc";
    baseName = tipoCfg.prefixo + "_" + ugNorm + "_" + stemLimpo + ".pdf";
  }

  var finalName = baseName;
  var stem = baseName.replace(/\.pdf$/i, "");
  var ver = 2;
  while (findSingleFile_(iniciaisFolder, finalName)) {
    finalName = stem + "_v" + ver + ".pdf";
    ver++;
  }

  var blob = Utilities.newBlob(bytes, "application/pdf", finalName);
  var created = iniciaisFolder.createFile(blob);
  var relPath = reqBaseName + "/" + tipoCfg.pasta + "/" + finalName;
  upsertMapEntry_(rootFolder, relPath, created.getId(), bytes.length);
  return {
    ok: true,
    fileId: created.getId(),
    relativePath: relPath,
    name: created.getName(),
    size: bytes.length,
    ug: ugNorm,
    neChaves: nesNorm
  };
}

function handleSaveProcesso_(rootFolder, req) {
  var safeName = sanitizePdfFilename_(req.fileName);
  if (!safeName) {
    return { ok: false, error: "Nome de arquivo PDF inválido." };
  }
  var bytes = decodeAndValidatePdfBase64_(req.dataBase64);

  var mAno = String(rootFolder.getName() || "").match(/(20\d{2})/);
  var ano = mAno ? mAno[1] : "2026";
  var procFolderName = "PROCESSOS MONTADOS " + ano;
  var procFolder = getOrCreateSubfolder_(rootFolder, procFolderName);

  var finalName = safeName;
  var stem = safeName.replace(/\.pdf$/i, "");
  var ver = 2;
  while (findSingleFile_(procFolder, finalName)) {
    finalName = stem + "_v" + ver + ".pdf";
    ver++;
  }

  var blob = Utilities.newBlob(bytes, "application/pdf", finalName);
  var created = procFolder.createFile(blob);
  var relPath = procFolderName + "/" + finalName;
  upsertMapEntry_(rootFolder, relPath, created.getId(), bytes.length);
  return {
    ok: true,
    fileId: created.getId(),
    relativePath: relPath,
    name: created.getName(),
    size: bytes.length
  };
}

function sanitizePdfFilename_(raw) {
  var name = String(raw || "").trim().replace(/^.*[\/\\]/, "");
  if (!name || name.indexOf("..") !== -1) return "";
  name = name.replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "");
  if (!/\.pdf$/i.test(name)) return "";
  return name;
}

function sanitizeFolderTitle_(raw) {
  var s = String(raw || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/^[\s.]+|[\s.]+$/g, "");
  return s || "FORNECEDOR";
}

function decodeAndValidatePdfBase64_(b64) {
  var s = String(b64 || "").trim();
  if (!s) {
    throw new Error("Conteúdo base64 do PDF ausente.");
  }
  var bytes = Utilities.base64Decode(s);
  if (!bytes || bytes.length < 5) {
    throw new Error("Arquivo PDF vazio ou inválido.");
  }
  if (bytes.length > MAX_BASE64_BYTES) {
    throw new Error("Arquivo PDF excede o limite de 15 MB para envio via Apps Script.");
  }
  // %PDF- = [37, 80, 68, 70, 45]
  if (bytes[0] !== 37 || bytes[1] !== 80 || bytes[2] !== 68 || bytes[3] !== 70 || bytes[4] !== 45) {
    throw new Error("O arquivo enviado não possui cabeçalho %PDF- válido.");
  }
  return bytes;
}

function getOrCreateSubfolder_(parentFolder, name) {
  var it = parentFolder.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parentFolder.createFolder(name);
}

function findFolderByPrefix_(parentFolder, prefix) {
  var subs = parentFolder.getFolders();
  while (subs.hasNext()) {
    var f = subs.next();
    if (f.getName().indexOf(prefix) === 0) return f;
  }
  return null;
}

function upsertMapEntry_(rootFolder, relPath, fileId, size) {
  var existingFile = findSingleFile_(rootFolder, MAP_FILENAME);
  var payload = null;
  if (existingFile) {
    try {
      payload = JSON.parse(existingFile.getBlob().getDataAsString("UTF-8"));
    } catch (_ignored) {}
  }
  if (!payload || !payload.files) {
    payload = loadOrBuildMap_(rootFolder, false);
  }
  payload.files[relPath] = { id: fileId, size: size };
  payload.updatedAt = new Date().toISOString();
  var content = JSON.stringify(payload);
  if (existingFile) {
    existingFile.setContent(content);
  } else {
    rootFolder.createFile(MAP_FILENAME, content, MimeType.PLAIN_TEXT);
  }
}

function timingSafeEqual_(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  var maxLen = Math.max(a.length, b.length);
  var diff = a.length ^ b.length;
  for (var i = 0; i < maxLen; i++) {
    var ca = i < a.length ? a.charCodeAt(i) : 0;
    var cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function findSingleFile_(folder, name) {
  var it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

function resolveAuthorizedEntry_(filesMap, relPath, targetId) {
  if (relPath && filesMap[relPath]) {
    return { relPath: relPath, entry: filesMap[relPath] };
  }
  if (targetId) {
    var keys = Object.keys(filesMap);
    for (var i = 0; i < keys.length; i++) {
      if (filesMap[keys[i]].id === targetId) {
        return { relPath: keys[i], entry: filesMap[keys[i]] };
      }
    }
  }
  if (relPath) {
    var reNe = /^(Empenhos(?: GVA)?\/\d{6})\/(NE_\d{6}_\d{4}NE\d{6})_v(\d+)_.*?(\d{14})(?:_\d+)?\.pdf$/i;
    var reNc = /^(Notas de Crédito\/\d{6})\/(NC_\d{6}_\d{4}NC\d{6})_v(\d+)_(\d{14})(?:_\d+)?\.pdf$/i;
    var mNe = reNe.exec(relPath);
    var mNc = !mNe ? reNc.exec(relPath) : null;
    var m = mNe || mNc;
    if (m) {
      var prefix = (m[1] + "/" + m[2] + "_v").toLowerCase();
      var re = mNe ? reNe : reNc;
      var allKeys = Object.keys(filesMap);
      var bestKey = "";
      var bestVer = -1;
      var bestTs = "";
      for (var k = 0; k < allKeys.length; k++) {
        var cand = allKeys[k];
        if (cand.toLowerCase().indexOf(prefix) !== 0) continue;
        var mc = re.exec(cand);
        var ver = mc ? parseInt(mc[3], 10) : 0;
        var ts = mc ? String(mc[4] || "") : "";
        if (!bestKey || ver > bestVer || (ver === bestVer && ts > bestTs)) {
          bestKey = cand;
          bestVer = ver;
          bestTs = ts;
        }
      }
      if (bestKey) {
        return { relPath: bestKey, entry: filesMap[bestKey] };
      }
    }
  }
  return null;
}

function buildRestrictedMap_(databaseJson) {
  var map = {};
  var list = (databaseJson && databaseJson.meta && databaseJson.meta.chaves_restritas_lgpd) || [];
  for (var i = 0; i < list.length; i++) {
    map[String(list[i]).toUpperCase()] = true;
  }
  return map;
}

function isRestrictedPdf_(relPath, fileName, restrictedMap) {
  if (!restrictedMap || Object.keys(restrictedMap).length === 0) {
    return false;
  }
  var name = String(fileName || "");
  var rel = String(relPath || "");
  var mNe = (rel + " " + name).match(/(160329|167329)_(\d{4}NE\d{6})/i);
  if (mNe && restrictedMap[(mNe[1] + ":" + mNe[2]).toUpperCase()]) {
    return true;
  }
  var mProc = rel.match(/^PROCESSOS (?:ESCANEADOS|MONTADOS) (\d{4})\/(160|167)[^\/]*\/.*NE_(\d+)/i);
  if (mProc) {
    var ugProc = mProc[2] + "329";
    var numPad = ("000000" + parseInt(mProc[3], 10)).slice(-6);
    if (restrictedMap[(ugProc + ":" + mProc[1] + "NE" + numPad).toUpperCase()]) {
      return true;
    }
  }
  var mNc = name.match(/^NC_(\d{6})_(\d{4}NC\d{6})_/i);
  if (mNc && restrictedMap[(mNc[1] + ":" + mNc[2]).toUpperCase()]) {
    return true;
  }
  return false;
}

function filterSafeFileMap_(filesMap, restrictedMap) {
  var out = {};
  var keys = Object.keys(filesMap || {});
  for (var i = 0; i < keys.length; i++) {
    var rel = keys[i];
    var fileName = rel.split("/").pop();
    if (!isRestrictedPdf_(rel, fileName, restrictedMap)) {
      out[rel] = filesMap[rel];
    }
  }
  return out;
}

function loadOrBuildMap_(rootFolder, forceRefresh) {
  var existingFile = findSingleFile_(rootFolder, MAP_FILENAME);
  if (!forceRefresh && existingFile) {
    try {
      var parsed = JSON.parse(existingFile.getBlob().getDataAsString("UTF-8"));
      var age = Date.now() - new Date(parsed.updatedAt || 0).getTime();
      if (parsed && parsed.files && age >= 0 && age < MAP_CACHE_TTL_MS) {
        return parsed;
      }
    } catch (_ignored) {}
  }

  var filesMap = {};
  for (var i = 0; i < ALLOWED_SUBFOLDERS.length; i++) {
    var subName = ALLOWED_SUBFOLDERS[i];
    var subIt = rootFolder.getFoldersByName(subName);
    if (subIt.hasNext()) {
      walkFolder_(subIt.next(), subName, filesMap);
    }
  }

  var payload = {
    updatedAt: new Date().toISOString(),
    files: filesMap
  };
  var content = JSON.stringify(payload);
  if (existingFile) {
    existingFile.setContent(content);
  } else {
    rootFolder.createFile(MAP_FILENAME, content, MimeType.PLAIN_TEXT);
  }
  return payload;
}

function walkFolder_(folder, prefix, filesMap) {
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    var name = f.getName();
    if (/\.pdf$/i.test(name)) {
      filesMap[prefix + "/" + name] = {
        id: f.getId(),
        size: f.getSize()
      };
    }
  }
  var subs = folder.getFolders();
  while (subs.hasNext()) {
    var s = subs.next();
    walkFolder_(s, prefix + "/" + s.getName(), filesMap);
  }
}
