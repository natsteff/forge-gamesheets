"use strict";

import {designerId} from "./designer-id.mjs?v=1";

import {canMoveSectionTo, moveSectionTo, sectionNeighbor} from "./sheet-order.mjs?v=1";
import {lineSelection, previewTargetAt} from "./preview-navigation.mjs?v=1";
import {numberedRows} from "./numbered-rows.mjs?v=1";

(() => {
  const root = document.querySelector("[data-designer-app]");
  if (!root) return;

  const $ = (name) => root.querySelector(`[data-${name}]`);
  const escape = (value) => String(value).replace(/[&<>"]/g, (character) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[character]);
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const id = designerId;
  const blockName = {header: "Header", score_table: "Score table", reference: "Reference", checklist: "Checklist", notes: "Notes",tracker:"Tracker",paper_pattern:"Paper pattern"};
  const liveSheetExtension = "io.github.natsteff.livesheet";
  const history = [];
  const future = [];
  let model = null;
  let selected = null;
  let saveTimer = null;
  let lastSaved = null;
  const printEngine = import("/static/fgs-renderer/browser.mjs?profile=fgs-page-1.3.1&layout=10")
    .then((module) => module.loadPrintEngine(new URL("/static/fgs-renderer/", location.href)));
  const logoTools = import("/static/fgs-renderer/browser.mjs?profile=fgs-page-1.3.1&layout=10");
  let contentTools=null;
  logoTools.then(tools=>{contentTools=tools;}).catch(error=>message(error.message));
  let previewRevision = 0;
  let latestPreviewLayout = null;
  let printPlanRevision = 0;
  let copiesManuallyEdited = false;
  function printSizeSelection() {
    const selection = {preset: $("print-size").value};
    if (selection.preset === "custom") Object.assign(selection, {
      width: $("custom-width").value, height: $("custom-height").value, unit: $("custom-unit").value
    });
    return selection;
  }
  function restoreFinishedSize(){
    const size=model.page.finished_size??{preset:"full"};
    $("print-size").value=size.preset;
    if(size.preset==="custom"){$("custom-width").value=size.width;$("custom-height").value=size.height;$("custom-unit").value=size.unit;}
    syncCustomBounds();updatePrintControls();
  }
  function saveFinishedSize() {
    const size=printSizeSelection();
    if(size.preset==="custom"){
      size.width=Number(size.width);size.height=Number(size.height);
      const factor=size.unit==="cm"?1/2.54:1;
      if(!Number.isFinite(size.width)||!Number.isFinite(size.height)||size.width*factor<0.5||size.width*factor>14||size.height*factor<0.5||size.height*factor>14){message("Enter custom dimensions between 0.5 and 14 inches.");return;}
    }
    commit(draft=>{draft.format_version="1.4";draft.page.finished_size=size;});
    updatePrintControls();
  }
  function restorePrintSheet(){
    const sheet=model.print_sheet??{paper:"inherit",copies:1,cut_guides:true,borderless:false};
    $("override-paper").checked=sheet.paper!=="inherit";
    $("print-paper").value=sheet.paper==="inherit"?model.page.size:sheet.paper;
    $("print-orientation").value=sheet.orientation??"auto";
    $("print-copies").value=sheet.copies;
    $("cut-guides").checked=sheet.cut_guides;$("borderless").checked=sheet.borderless;
    copiesManuallyEdited=false;
    updatePaperControls();
  }
  function updatePaperControls(){
    const override=$("override-paper").checked;
    $("paper-override").hidden=!override;
    $("paper-summary").hidden=override;
    $("paper-summary").textContent=`Printer paper: same as sheet (${model.page.size.toUpperCase()})`;
  }
  function printSheetDefinition(){
    const options=printSheetOptions();
    return {paper:$("override-paper").checked?options.paper:"inherit",orientation:options.orientation,copies:options.copies,cut_guides:options.cutGuides,borderless:options.borderless};
  }
  function syncCustomBounds() {
    const cm=$("custom-unit").value==="cm";
    for(const name of ["custom-width","custom-height"]){$(name).min=cm?"1.27":"0.5";$(name).max=cm?"35.56":"14";}
  }
  function updatePrintControls() {
    const preset=$("print-size").value;
    const compact=preset!=="full";
    const pdf=$("export-pdf");
    const printSheet=$("open-print-sheet");
    pdf.classList.toggle("primary-button",!compact);
    pdf.classList.toggle("secondary-button",compact);
    printSheet.classList.toggle("primary-button",compact);
    printSheet.classList.toggle("secondary-button",!compact);
    if(compact)pdf.parentElement.insertBefore(printSheet,pdf);
    else pdf.parentElement.insertBefore(pdf,printSheet);
    $("custom-size").hidden=preset!=="custom";
    $("print-note-full").hidden=compact;
    $("print-note-compact").hidden=!compact;
    printSheet.hidden=!compact;
    printSheet.disabled=!compact;
    preview();
  }
  function printQuery(sheet = false) {
    const size = printSizeSelection();
    const query = new URLSearchParams({print_size: size.preset});
    if (size.preset === "custom") Object.entries({custom_width:size.width,custom_height:size.height,custom_unit:size.unit}).forEach(([key,value])=>query.set(key,value));
    if (sheet) Object.entries({print_sheet:"true",paper:printSheetOptions().paper,orientation:$("print-orientation").value,copies:$("print-copies").value,cut_guides:String($("cut-guides").checked),borderless:String($("borderless").checked)}).forEach(([key,value])=>query.set(key,value));
    return `/sheet-designer/export.pdf?${query}`;
  }
  function printSheetOptions() {
    return {paper:$("override-paper").checked?$("print-paper").value:model.page.size,orientation:$("print-orientation").value,copies:Number($("print-copies").value),cutGuides:$("cut-guides").checked,borderless:$("borderless").checked};
  }
  async function updatePrintPlan() {
    const revision=++printPlanRevision;
    const eligible=$("print-size").value==="half"&&printSheetOptions().paper===model.page.size;
    $("borderless").disabled=!eligible;
    if(!eligible && $("borderless").checked){
      $("borderless").checked=false;
      if(!copiesManuallyEdited)$("print-copies").value="1";
    }
    try {
      const engine=await printEngine;
      const result=engine.layout(model,printSizeSelection());
      if(!result.fits)throw new Error(result.reason || `Section "${result.overflow}" does not fit at this print size.`);
      const plan=engine.printSheetPlan(result,printSheetOptions());
      if(revision!==printPlanRevision)return;
      const counts=plan.pages.map(page=>page.length).join(" + ");
      const marginNote=plan.borderless?"Edge-to-edge printing required.":plan.cutGuides?"0.5-inch printable margin, including cut guides.":"0.5-inch printable margin; cut guides off.";
      $("print-plan").textContent=`Output: ${plan.paper.toUpperCase()} ${plan.orientation} PDF; ${plan.capacity} ${plan.capacity===1?"copy":"copies"} per page. ${plan.pages.length} ${plan.pages.length===1?"page":"pages"} (${counts}). Preview shows page 1. ${marginNote}`;
      $("print-sheet-preview").innerHTML=engine.toPrintSheetSvg(result,printSheetOptions());
    } catch(error) {if(revision===printPlanRevision){$("print-plan").textContent=error.message;$("print-sheet-preview").innerHTML="";}}
  }

  const calculationKind = (label) => {
    const normalized = String(label).trim().replace(/\s+/g, " ").toLowerCase();
    if (normalized === "grand total") return "grand-total";
    if (normalized === "total") return "total";
    return null;
  };

  const scoreLabels = (block) => block.show_total ? [...block.score_rows, block.total_label || "Total"] : block.score_rows;

  const locate = () => {
    for (const [rowIndex, row] of model.rows.entries()) {
      const blockIndex = row.blocks.findIndex((block) => block.id === selected);
      if (blockIndex >= 0) return {row, rowIndex, block: row.blocks[blockIndex], blockIndex};
    }
    return null;
  };

  function commit(change) {
    const before=clone(model);
    try {change(model);contentTools?.validateFill(model);}catch(error){model=before;message(error.message);render();return;}
    history.push(before);
    if (history.length > 50) history.shift();
    future.length = 0;
    render();
    queueSave();
  }

  function queueSave() {
    clearTimeout(saveTimer);
    $("save-status").textContent = "Unsaved changes";
    saveTimer = setTimeout(save, 350);
  }

  async function flushSave() {
    if (!model) return true;
    if (!saveTimer) return true;
    clearTimeout(saveTimer);
    saveTimer = null;
    return save();
  }

  async function save() {
    saveTimer = null;
    try {
      const response = await fetch("/sheet-designer/document", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(model)
      });
      if (!response.ok) throw new Error((await response.json()).detail || "The draft could not be saved.");
      const saved = await response.json();
      lastSaved = clone(saved);
      localStorage.setItem("forge-sheet-designer-draft", JSON.stringify(saved));
      $("save-status").textContent = "✓ Saved";
      message("");
      return true;
    } catch (error) {
      if (lastSaved) model = clone(lastSaved);
      $("save-status").textContent = "Save failed";
      message(error.message);
      render();
      return false;
    }
  }

  function message(text, kind = "general") {
    $("message").hidden = !text;
    $("message").textContent = text;
    $("message").dataset.kind = text ? kind : "";
  }

  function moveRow(from, to) {
    if (to < 0 || to >= model.rows.length || from === to) return;
    commit((draft) => draft.rows.splice(to, 0, draft.rows.splice(from, 1)[0]));
  }

  function moveSection(blockId, direction) {
    const neighbor = sectionNeighbor(model, blockId, direction);
    if (!neighbor || neighbor.blocked) return;
    commit((draft) => moveSectionTo(draft, blockId, neighbor.block.id));
  }

  function structure() {
    const sectionCount = model.rows.reduce((count, row) => count + row.blocks.length, 0);
    $("section-count").textContent = `${sectionCount} section${sectionCount === 1 ? "" : "s"}`;
    $("structure-list").innerHTML = model.rows.map((row, rowIndex) => `<div class="designer-structure-row">
      <div class="designer-row-toolbar"><span>Row ${rowIndex + 1} · ${row.blocks.length === 2 ? "left and right" : "full width"}</span>
        <span class="designer-row-actions">
          <button type="button" data-row-up="${rowIndex}" aria-label="Move entire row ${rowIndex + 1} up" ${rowIndex === 0 ? "disabled" : ""}>↑</button>
          <button type="button" data-row-down="${rowIndex}" aria-label="Move entire row ${rowIndex + 1} down" ${rowIndex === model.rows.length - 1 ? "disabled" : ""}>↓</button>
        </span>
      </div>
      ${row.blocks.map((block) => {
        const up = sectionNeighbor(model, block.id, -1);
        const down = sectionNeighbor(model, block.id, 1);
        const label = escape(block.title || blockName[block.type]);
        return `
      <div class="designer-structure-item${selected === block.id ? " is-selected" : ""}" draggable="true" data-block-id="${escape(block.id)}">
        <button type="button" class="designer-section-select" data-select="${escape(block.id)}">
          <span aria-hidden="true">⠿</span><span>${escape(block.title || blockName[block.type])}</span>
        </button>
        <span class="designer-mini-actions">
          <button type="button" data-up="${escape(block.id)}" aria-label="Move ${label} before ${up ? escape(up.block.title) : "previous section"}" ${!up || up.blocked ? "disabled" : ""}>↑</button>
          <button type="button" data-down="${escape(block.id)}" aria-label="Move ${label} after ${down ? escape(down.block.title) : "next section"}" ${!down || down.blocked ? "disabled" : ""}>↓</button>
        </span>
      </div>`;}).join("")}</div>`).join("");
    root.querySelectorAll("[data-select]").forEach((button) => button.addEventListener("click", () => { selected = button.dataset.select; render(); }));
    root.querySelectorAll("[data-up]").forEach((button) => button.addEventListener("click", () => moveSection(button.dataset.up, -1)));
    root.querySelectorAll("[data-down]").forEach((button) => button.addEventListener("click", () => moveSection(button.dataset.down, 1)));
    root.querySelectorAll("[data-row-up]").forEach((button) => button.addEventListener("click", () => moveRow(Number(button.dataset.rowUp), Number(button.dataset.rowUp) - 1)));
    root.querySelectorAll("[data-row-down]").forEach((button) => button.addEventListener("click", () => moveRow(Number(button.dataset.rowDown), Number(button.dataset.rowDown) + 1)));
    root.querySelectorAll("[draggable=true]").forEach((item) => {
      item.addEventListener("dragstart", (event) => event.dataTransfer.setData("text/plain", item.dataset.blockId));
      item.addEventListener("dragover", (event) => event.preventDefault());
      item.addEventListener("drop", (event) => {
        event.preventDefault();
        const fromId = event.dataTransfer.getData("text/plain");
        if (fromId === item.dataset.blockId) return;
        if (!canMoveSectionTo(model, fromId, item.dataset.blockId)) {
          message("Sections cannot cross a full-width row. Use the row arrows to move the whole row.");
          return;
        }
        commit((draft) => moveSectionTo(draft, fromId, item.dataset.blockId));
      });
    });
  }

  function previewBlock(block) {
    if (block.type === "header") return `<section class="preview-header"><h2>${escape(block.title)}</h2><p>${escape(block.subtitle)}</p></section>`;
    if (block.type === "score_table") {
      const heads = block.players.map((player, index) => `<th>${escape(player || `Player ${index + 1}`)}</th>`).join("");
      const rows = scoreLabels(block).map((label) => {
        const kind = calculationKind(label);
        const marker = kind ? '<small class="preview-calculated">Calculated</small>' : "";
        return `<tr class="${kind || "score"}"><th>${escape(label)}${marker}</th>${block.players.map(() => "<td></td>").join("")}</tr>`;
      }).join("");
      return `<section><h3>${escape(block.title)}</h3><table><thead><tr><th>${escape(block.first_column_heading ?? "Category")}</th>${heads}</tr></thead><tbody>${rows}</tbody></table></section>`;
    }
    if (block.type === "notes") return `<section><h3>${escape(block.title)}</h3><div class="preview-note-lines">${Array.from({length: block.lines}, () => "<i></i>").join("")}</div></section>`;
    const items = block.items.map((item) => block.type === "checklist" ? `<li>□ ${escape(item)}</li>` : `<li>${escape(item)}</li>`).join("");
    return `<section><h3>${escape(block.title)}</h3><ul class="${block.type}">${items}</ul></section>`;
  }

  function preview() {
    const page = $("sheet-preview");
    const fitMessage = $("fit-message");
    const revision = ++previewRevision;
    page.className = "sheet-preview is-print-profile";
    printEngine.then((engine) => {
      if (revision !== previewRevision) return;
      const result = engine.layout(model, printSizeSelection());
      latestPreviewLayout = result.fits ? result : null;
      page.innerHTML = engine.toSvg(result);
      page.style.width=result.fitScale===undefined?"":`${Math.round(result.width*96/72)}px`;
      const info=$('fit-info');
      if(result.fits&&result.fitScale!==undefined){
        const percent=Math.round(result.fitScale*100);
        const measured=model.rows.some(row=>row.blocks.some(block=>block.type==="paper_pattern"||block.type==="tracker"));
        info.textContent=`Compact design fitted at ${percent}%. Approximate body text: ${result.effectiveBodySize.toFixed(1)} pt. Review the preview at its finished size before printing.${measured&&result.fitScale<1?" Pattern spacing and tracker marks also shrink physically.":""}`;
        info.hidden=false;
      }else info.hidden=true;
      fitMessage.textContent = result.fits ? "" : (result.reason || `Section "${result.overflow}" does not fit at the selected print size.`);
      fitMessage.hidden = result.fits;
    }).catch((error) => {
      if (revision === previewRevision) {
        latestPreviewLayout = null;
        $('fit-info').hidden=true;
        fitMessage.hidden = false;
        fitMessage.textContent = `Print size cannot be previewed: ${error.message}`;
      }
    });
  }

  function previewPoint(event) {
    const svg = $("sheet-preview").querySelector("svg");
    const matrix = svg?.getScreenCTM();
    if (!matrix) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    return point.matrixTransform(matrix.inverse());
  }

  function focusPreviewTarget(target) {
    if (target.blockId) {
      selected = target.blockId;
      render();
    }
    const fields = {
      title: '[data-field="title"]', subtitle: '[data-field="subtitle"]',
      first_column_heading: "[data-first-column-heading]", players: '[data-list="players"]',
      score_rows: '[data-list="score_rows"]', items: '[data-list="items"]',
      lines: '[data-field="lines"]', footer: "[data-footer]"
    };
    const input = (target.field === "footer" ? $("footer") : $("properties-panel").querySelector(fields[target.field] || fields.title))
      || $("properties-panel").querySelector(fields.title);
    if (!input) return;
    input.focus({preventScroll:true});
    if (input.tagName === "TEXTAREA" && target.lineIndex !== undefined) {
      const {start,end} = lineSelection(input.value, target.lineIndex);
      input.setSelectionRange(start,end);
    }
    input.scrollIntoView({block:"center"});
  }

  $("sheet-preview").addEventListener("mousemove", (event) => {
    const point=previewPoint(event);
    $("sheet-preview").style.cursor=point&&previewTargetAt(latestPreviewLayout,point.x,point.y)?"pointer":"";
  });
  $("sheet-preview").addEventListener("click", (event) => {
    const point=previewPoint(event);
    const target=point&&previewTargetAt(latestPreviewLayout,point.x,point.y);
    if(target)focusPreviewTarget(target);
  });

  const textList = (label, items, key) => `<label>${label}<textarea data-list="${key}" rows="${Math.min(12, Math.max(4, items.length))}">${escape(items.join("\n"))}</textarea></label>`;
  function properties() {
    const found = locate();
    if (!found) { $("properties-title").textContent = "Section"; $("properties-panel").innerHTML = "<p>Select a section to edit it.</p>"; return; }
    const {block, row, rowIndex, blockIndex} = found;
    $("properties-title").textContent = blockName[block.type];
    let fields = `<label>${block.type === "score_table" ? "Score table title" : "Heading"}<input data-field="title" maxlength="160" value="${escape(block.title)}"></label>`;
    if (block.type === "score_table") fields += `<label>First column heading<input data-first-column-heading maxlength="80" value="${escape(block.first_column_heading ?? "Category")}"></label>`;
    if (block.type === "header") fields += `<label>Subtitle<input data-field="subtitle" maxlength="240" value="${escape(block.subtitle)}"></label><div class="designer-logo-upload"><span>Header logo (PNG or JPEG)</span><button class="secondary-button" data-logo-trigger type="button">Choose logo</button><input data-logo-upload type="file" accept="image/png,image/jpeg" hidden><small>${block.logo ? "Current logo attached" : "No logo selected"}</small></div><label>Logo description (leave blank if decorative)<input data-logo-alt maxlength="120" value="${escape(block.logo?.alt || "")}"></label>${block.logo ? '<button class="secondary-button" data-remove-logo type="button">Remove logo</button>' : ""}`;
    if (block.type === "score_table") fields += `<label>Players<input data-player-count type="number" min="1" max="12" value="${block.players.length}"></label>${textList("Player headings (one per line)", block.players, "players")}${textList("Score rows (one per line)", scoreLabels(block), "score_rows")}<p class="designer-field-help">Press Return to add or remove rows. A row named <strong>Total</strong> becomes a calculated subtotal; <strong>Grand Total</strong> adds the subtotals.</p><div class="designer-calculation-actions"><button class="secondary-button" data-add-total type="button">＋ Add Total row</button><button class="secondary-button" data-add-grand-total type="button">＋ Add Grand Total row</button></div><fieldset class="designer-row-generator"><legend>Generate numbered rows</legend><label>Label (optional)<input data-row-prefix maxlength="60" value="Round"></label><div><label>Start<input data-row-start type="number" min="-999" max="999" value="1"></label><label>Number of rows<input data-row-count type="number" min="1" max="30" value="10"></label></div><button class="secondary-button" data-generate-rows type="button">Generate rows</button></fieldset>`;
    if (block.type === "reference" || block.type === "checklist") fields += `${textList(`${block.type === "checklist" ? "Checklist items" : "Reminders"} (one per line)`, block.items, "items")}<p class="designer-field-help">Each line appears as a separate ${block.type === "checklist" ? "checkbox" : "reminder"}.</p>`;
    if (block.type === "notes") fields += `<label>Writing lines<input data-field="lines" type="number" min="1" max="20" value="${block.lines}"></label>`;
    fields += `<div class="designer-property-actions"><button class="secondary-button" data-duplicate type="button">Duplicate</button>${row.blocks.length === 1 && rowIndex < model.rows.length - 1 && model.rows[rowIndex + 1].blocks.length === 1 ? '<button class="secondary-button" data-pair type="button">Pair with next</button>' : ""}${row.blocks.length === 2 ? '<button class="secondary-button" data-unpair type="button">Use full width</button>' : ""}${model.rows.length === 1 && row.blocks.length === 1 ? "" : '<button class="danger-button" data-delete type="button">Delete</button>'}</div>`;
    if (model.rows.length === 1 && row.blocks.length === 1) fields += '<div class="designer-section-notice" data-delete-help role="note"><strong>Section cannot be deleted</strong>This is the only section. Add another section before deleting it.</div>';
    $("properties-panel").innerHTML = fields;
    if(["tracker","paper_pattern"].includes(block.type))logoTools.then(tools=>{
      if(locate()?.block!==block||$("properties-panel").querySelector(".content-controls"))return;
      const controls=tools.contentControls(block,{canFill:row.blocks.length===1&&rowIndex===model.rows.length-1,change:next=>commit(()=>{row.blocks[row.blocks.indexOf(block)]=next;}),onError:message});
      $("properties-panel").insertBefore(controls,$("properties-panel").querySelector(".designer-property-actions"));
    });
    root.querySelectorAll("[data-field]").forEach((input) => input.addEventListener("change", () => commit(() => { block[input.dataset.field] = input.type === "number" ? Number(input.value) : input.value; })));
    root.querySelector("[data-first-column-heading]")?.addEventListener("change", (event) => commit((draft) => {
      const heading = event.target.value.trim() || "Category";
      if (heading === "Category") delete block.first_column_heading;
      else {if(["1.0","1.1"].includes(draft.format_version))draft.format_version = "1.2"; block.first_column_heading = heading;}
    }));
    root.querySelector("[data-logo-trigger]")?.addEventListener("click", () => root.querySelector("[data-logo-upload]").click());
    root.querySelector("[data-logo-upload]")?.addEventListener("change", async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      try {
        const alt = root.querySelector("[data-logo-alt]").value.trim();
        const logo = await (await logoTools).prepareHeaderLogo(file, alt, !alt);
        commit((draft) => {
          if (draft.format_version === "1.0") draft.format_version = "1.1";
          draft.rows.flatMap((item) => item.blocks).forEach((item) => {if (item.id !== block.id) delete item.logo;});
          const target = draft.rows.flatMap((item) => item.blocks).find((item) => item.id === block.id);
          if (target) target.logo = logo;
        });
      } catch (error) { message(error.message); }
    });
    root.querySelector("[data-logo-alt]")?.addEventListener("change", (event) => {
      if (!block.logo) return;
      commit(() => {block.logo.alt = event.target.value.trim();block.logo.decorative = !block.logo.alt;});
    });
    root.querySelector("[data-remove-logo]")?.addEventListener("click", () => commit(() => {delete block.logo;}));
    root.querySelectorAll("[data-list]").forEach((input) => {
      if (input.dataset.list === "score_rows" || input.dataset.list === "items") return;
      input.addEventListener("change", () => commit(() => { block[input.dataset.list] = input.value.split("\n").map((item) => item.trim()).filter(Boolean); }));
    });
    const scoreRows = root.querySelector('[data-list="score_rows"]');
    if (scoreRows) {
      let beforeEdit = null;
      scoreRows.addEventListener("focus", () => { beforeEdit = clone(model); }, {once: true});
      scoreRows.addEventListener("input", () => {
        const rows = scoreRows.value.split("\n").map((item) => item.trim()).filter(Boolean);
        if (!rows.length) {
          message("A score table needs at least one row.");
          return;
        }
        if (rows.length > 30) {
          message("A score table may contain at most 30 rows.");
          return;
        }
        block.score_rows = rows;
        block.show_total = false;
        message("");
        preview();
        queueSave();
      });
      scoreRows.addEventListener("blur", () => {
        const count = scoreRows.value.split("\n").map((item) => item.trim()).filter(Boolean).length;
        if (!count || count > 30) {
          render();
          return;
        }
        if (!beforeEdit || JSON.stringify(beforeEdit) === JSON.stringify(model)) return;
        history.push(beforeEdit);
        if (history.length > 50) history.shift();
        future.length = 0;
        render();
      });
    }
    const itemList = root.querySelector('[data-list="items"]');
    if (itemList) {
      let beforeEdit = null;
      itemList.addEventListener("focus", () => { beforeEdit = clone(model); }, {once: true});
      itemList.addEventListener("input", () => {
        const items = itemList.value.split("\n").map((item) => item.trim()).filter(Boolean);
        if (!items.length) {
          message(`A ${blockName[block.type].toLowerCase()} section needs at least one item.`);
          return;
        }
        if (items.length > 30) {
          message("A section may contain at most 30 items.");
          return;
        }
        block.items = items;
        message("");
        preview();
        queueSave();
      });
      itemList.addEventListener("blur", () => {
        const count = itemList.value.split("\n").map((item) => item.trim()).filter(Boolean).length;
        if (!count || count > 30) {
          render();
          return;
        }
        if (!beforeEdit || JSON.stringify(beforeEdit) === JSON.stringify(model)) return;
        history.push(beforeEdit);
        if (history.length > 50) history.shift();
        future.length = 0;
        render();
      });
    }
    const count = root.querySelector("[data-player-count]");
    if (count) count.addEventListener("change", () => commit(() => { const wanted = Math.max(1, Math.min(12, Number(count.value))); block.players = Array.from({length: wanted}, (_, index) => block.players[index] || `Player ${index + 1}`); }));
    const addCalculationRow = (label) => {
      if (scoreLabels(block).length >= 30) {
        message("A score table may contain at most 30 rows.");
        return;
      }
      commit(() => {
        block.score_rows = scoreLabels(block);
        block.show_total = false;
        block.score_rows.push(label);
      });
    };
    root.querySelector("[data-add-total]")?.addEventListener("click", () => addCalculationRow("Total"));
    root.querySelector("[data-add-grand-total]")?.addEventListener("click", () => addCalculationRow("Grand Total"));
    const generateRows = root.querySelector("[data-generate-rows]");
    if (generateRows) generateRows.addEventListener("click", () => {
      const prefix = root.querySelector("[data-row-prefix]").value.trim();
      const start = Number(root.querySelector("[data-row-start]").value);
      const count = Number(root.querySelector("[data-row-count]").value);
      if (!Number.isInteger(start) || start < -999 || start > 999 || !Number.isInteger(count) || count < 1 || count > 30) {
        message("Choose a whole-number start and generate between 1 and 30 rows.");
        return;
      }
      if (block.score_rows.length && !confirm(`Replace the existing ${block.score_rows.length} score row${block.score_rows.length === 1 ? "" : "s"}?`)) return;
      commit(() => { block.score_rows = numberedRows(prefix, start, count); });
    });
    root.querySelector("[data-duplicate]").addEventListener("click", () => commit((draft) => { const copy = clone(block); copy.id = id(block.type); copy.title = `${copy.title} copy`; delete copy.logo; draft.rows.splice(rowIndex + 1, 0, {id: id("row"), blocks: [copy]}); selected = copy.id; }));
    root.querySelector("[data-delete]")?.addEventListener("click", () => commit((draft) => { row.blocks.splice(blockIndex, 1); if (!row.blocks.length) draft.rows.splice(rowIndex, 1); selected = draft.rows[0]?.blocks[0]?.id || null; }));
    root.querySelector("[data-pair]")?.addEventListener("click", () => commit((draft) => { row.blocks.push(draft.rows[rowIndex + 1].blocks[0]); draft.rows.splice(rowIndex + 1, 1); }));
    root.querySelector("[data-unpair]")?.addEventListener("click", () => commit((draft) => { const moved = row.blocks.splice(blockIndex, 1)[0]; draft.rows.splice(rowIndex + 1, 0, {id: id("row"), blocks: [moved]}); }));
  }

  function render() {
    $("document-title").value = model.title;
    $("page-size").value = model.page.size;
    $("orientation").value = model.page.orientation;
    $("accent").value = model.theme.accent;
    $("footer").value = model.footer || "";
    $("designer-notes").value = model.designer_notes || "";
    $("undo").disabled = !history.length;
    $("redo").disabled = !future.length;
    structure(); preview(); properties();
  }

  function activateDocument(document) {
    clearTimeout(saveTimer);
    saveTimer = null;
    model = document;
    restoreFinishedSize();
    lastSaved = clone(document);
    selected = model.rows[0].blocks[0].id;
    history.length = 0;
    future.length = 0;
    localStorage.setItem("forge-sheet-designer-draft", JSON.stringify(model));
    $("startup").hidden = true;
    $("editor-shell").hidden = false;
    if ($("livesheet")) $("livesheet").textContent = model.extensions?.[liveSheetExtension]?.enabled ? "LiveSheet ready" : "LiveSheet";
    if ($("game-link")) {
      $("game-link").textContent = "Associate game";
      $("game-box-dimensions").hidden = true;
      refreshGameAssociation().catch((error) => message(error.message));
    }
    $("save-status").textContent = "✓ Saved";
    message("");
    render();
  }

  async function requestDocument(url, options = {}) {
    const response = await fetch(url, options);
    if (!response.ok) throw new Error((await response.json()).detail || "The sheet operation failed.");
    return response.json();
  }

  function showGameAssociation(association) {
    if (!$("game-link")) return;
    $("game-link").textContent = association ? `Game: ${association.game_title}` : "Associate game";
    const boxDimensions = $("game-box-dimensions");
    boxDimensions.hidden = !association?.available || !association.box_dimensions;
    boxDimensions.textContent = boxDimensions.hidden ? "" : `Associated game box size is ${association.box_dimensions}.`;
    boxDimensions.title = boxDimensions.hidden ? "" : "Outside box dimensions (length × width × depth); reference only";
    $("game-link-current").textContent = association
      ? `${association.available ? "Currently associated with" : "Associated game is currently unavailable:"} ${association.game_title}`
      : "This GameSheet is not associated with a game.";
    $("remove-game-link").hidden = !association;
  }

  function populateGameResults(games, association, suggestedGameId) {
    const select = $("game-results");
    select.replaceChildren();
    if (!games.length) {
      const option = document.createElement("option");
      option.textContent = "No matching games";
      option.disabled = true;
      option.selected = true;
      select.append(option);
      return;
    }
    games.forEach((game) => {
      const option = document.createElement("option");
      option.value = String(game.id);
      option.textContent = game.title;
      option.selected = game.id === (association?.game_id ?? suggestedGameId);
      select.append(option);
    });
  }

  async function refreshGameAssociation(query = "") {
    if (!$("game-link")) return null;
    const url = query === null
      ? "/sheet-designer/game-association"
      : `/sheet-designer/game-association?q=${encodeURIComponent(query)}`;
    const details = await requestDocument(url);
    showGameAssociation(details.association);
    $("game-search").value = details.query;
    populateGameResults(details.games, details.association, details.suggested_game_id);
    return details;
  }

  async function showSheetLibrary() {
    if (!await flushSave()) return;
    try {
      const workspace = await requestDocument("/sheet-designer/documents");
      $("sheet-list").innerHTML = workspace.documents.map((document) => `
        <article class="designer-sheet-item${document.id === workspace.current_id ? " is-current" : ""}">
          <button class="designer-sheet-open" type="button" data-open-id="${document.id}"><strong>${escape(document.title)}</strong><span>${document.id === workspace.current_id ? "Currently open" : "Open sheet"}</span></button>
          <button class="secondary-button" type="button" data-duplicate-id="${document.id}">Duplicate</button>
          <button class="danger-button" type="button" data-delete-id="${document.id}">Delete</button>
        </article>`).join("");
      root.querySelectorAll("[data-open-id]").forEach((button) => button.addEventListener("click", async () => {
        try {
          activateDocument(await requestDocument(`/sheet-designer/documents/${button.dataset.openId}/open`, {method: "POST"}));
          $("open-dialog").close();
        } catch (error) { message(error.message); }
      }));
      root.querySelectorAll("[data-duplicate-id]").forEach((button) => button.addEventListener("click", async () => {
        try {
          activateDocument(await requestDocument(`/sheet-designer/documents/${button.dataset.duplicateId}/duplicate`, {method: "POST"}));
          $("open-dialog").close();
        } catch (error) { message(error.message); }
      }));
      root.querySelectorAll("[data-delete-id]").forEach((button) => button.addEventListener("click", async () => {
        const item = button.closest(".designer-sheet-item");
        const title = item.querySelector("strong").textContent;
        if (!confirm(`Delete “${title}”? This cannot be undone.`)) return;
        try {
          activateDocument(await requestDocument(`/sheet-designer/documents/${button.dataset.deleteId}`, {method: "DELETE"}));
          $("open-dialog").close();
          await showSheetLibrary();
        } catch (error) { message(error.message); }
      }));
      $("open-dialog").showModal();
    } catch (error) { message(error.message); }
  }

  async function addBlock() {
    const type = $("section-type").value;
    const templates = {
      header: {type: "header", title: "Sheet title", subtitle: ""},
      score_table: {type: "score_table", title: "Score table", players: ["Player 1", "Player 2"], score_rows: ["Round 1", "Total"], show_total: false, total_label: "Total"},
      reference: {type: "reference", title: "Reference", items: ["Helpful reminder"]},
      checklist: {type: "checklist", title: "Checklist", items: ["First objective"]},
      notes: {type: "notes", title: "Notes", lines: 5},
      tracker:(await logoTools).newContent("tracker"),
      paper_pattern:(await logoTools).newContent("paper_pattern")
    };
    if (!templates[type]) return;
    commit((draft) => { const block = {...templates[type], id: id(type)};if(["tracker","paper_pattern"].includes(type)&&draft.format_version!=="1.4")draft.format_version="1.3";draft.rows.push({id: id("row"), blocks: [block]}); selected = block.id; });
  }

  $("document-title").addEventListener("change", (event) => commit((draft) => { draft.title = event.target.value; }));
  $("page-size").addEventListener("change", (event) => commit((draft) => { draft.page.size = event.target.value; }));
  $("orientation").addEventListener("change", (event) => commit((draft) => { draft.page.orientation = event.target.value; }));
  $("print-size").addEventListener("change", saveFinishedSize);
  ["custom-width","custom-height","custom-unit"].forEach(name=>$(name).addEventListener("change",()=>{syncCustomBounds();if($("print-size").value==="custom")saveFinishedSize();}));
  syncCustomBounds();
  $("open-print-sheet").disabled=true;
  $("export-fgs").addEventListener("click", async (event) => {
    event.preventDefault();
    if (!await flushSave()) return;
    location.href=$("export-fgs").href;
  });
  $("export-pdf").addEventListener("click", async (event) => {
    event.preventDefault();
    if (!await flushSave()) return;
    try {
      const result=(await printEngine).layout(model,printSizeSelection());
      if (!result.fits) throw new Error(result.reason || `Section "${result.overflow}" does not fit at the selected print size.`);
      location.href=printQuery();
    } catch(error) {message(error.message);}
  });
  $("open-print-sheet").addEventListener("click", () => {
    restorePrintSheet();
    $("print-sheet-dialog").showModal();
    updatePrintPlan();
  });
  $("override-paper").addEventListener("change",()=>{updatePaperControls();updatePrintPlan();});
  ["print-paper","print-orientation","cut-guides"].forEach(name=>$(name).addEventListener("change",updatePrintPlan));
  $("print-copies").addEventListener("input",()=>{copiesManuallyEdited=true;updatePrintPlan();});
  $("print-copies").addEventListener("change",()=>{copiesManuallyEdited=true;updatePrintPlan();});
  $("borderless").addEventListener("change",()=>{
    if(!copiesManuallyEdited)$("print-copies").value=$("borderless").checked?"2":"1";
    updatePrintPlan();
  });
  $("close-print-sheet").addEventListener("click",()=>$("print-sheet-dialog").close());
  $("print-sheet-form").addEventListener("submit",async(event)=>{
    event.preventDefault();
    try {
      const engine=await printEngine;
      const result=engine.layout(model,printSizeSelection());
      if (!result.fits) throw new Error(result.reason || `Section "${result.overflow}" does not fit at the selected print size.`);
      engine.printSheetPlan(result,printSheetOptions());
      if (!await flushSave()) return;
      const response=await fetch(printQuery(true));
      if(!response.ok){
        const problem=await response.json().catch(()=>({}));
        throw new Error(problem.detail||`Print-sheet export failed (${response.status}).`);
      }
      const pdf=await response.blob();
      const sheet=printSheetDefinition();
      if(JSON.stringify(model.print_sheet)!==JSON.stringify(sheet))commit(draft=>{draft.format_version="1.4";draft.print_sheet=sheet;});
      if (!await flushSave()) return;
      const stem=model.title.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,"-").trim().replace(/[. ]+$/g,"")||"Game Sheet";
      const link=document.createElement("a");
      link.href=URL.createObjectURL(pdf);link.download=`${stem} - print sheet.pdf`;
      document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      $("print-sheet-dialog").close();
    } catch(error) {message(error.message);}
  });
  $("accent").addEventListener("change", (event) => commit((draft) => { draft.theme.accent = event.target.value; }));
  $("footer").addEventListener("change", (event) => commit((draft) => {
    const footer = event.target.value.trim();
    if (footer) { if (draft.format_version === "1.0") draft.format_version = "1.1"; draft.footer = footer; }
    else delete draft.footer;
  }));
  $("designer-notes").addEventListener("change", (event) => commit((draft) => {
    const notes = event.target.value;
    if (notes) {if(["1.0","1.1"].includes(draft.format_version))draft.format_version = "1.2"; draft.designer_notes = notes;}
    else delete draft.designer_notes;
  }));
  $("add-block").addEventListener("click", addBlock);
  $("new-sheet").addEventListener("click", async () => {
    if (!await flushSave()) return;
    $("new-title").value = "Untitled Game Sheet";
    $("new-size").value = model?.page.size || "letter";
    $("new-orientation").value = model?.page.orientation || "portrait";
    root.querySelector("[data-new-template]").value = "score_sheet";
    $("new-dialog").showModal();
    $("new-title").select();
  });
  $("open-sheets").addEventListener("click", showSheetLibrary);
  root.querySelectorAll("[data-about-designer]").forEach((button) => button.addEventListener("click", () => $("about-dialog").showModal()));
  $("close-about").addEventListener("click", () => $("about-dialog").close());
  $("dismiss-about").addEventListener("click", () => $("about-dialog").close());
  $("game-link")?.addEventListener("click", async () => {
    if (!await flushSave()) return;
    try {
      await refreshGameAssociation(null);
      $("game-link-dialog").showModal();
    } catch (error) { message(error.message); }
  });
  $("game-search-button")?.addEventListener("click", async () => {
    try { await refreshGameAssociation($("game-search").value); }
    catch (error) { message(error.message); }
  });
  $("game-search")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); $("game-search-button").click(); }
  });
  $("close-game-link")?.addEventListener("click", () => $("game-link-dialog").close());
  $("cancel-game-link")?.addEventListener("click", () => $("game-link-dialog").close());
  $("game-link-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await requestDocument("/sheet-designer/game-association", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({game_id: $("game-results").value})
      });
      await refreshGameAssociation();
      $("game-link-dialog").close();
    } catch (error) { message(error.message); }
  });
  $("remove-game-link")?.addEventListener("click", async () => {
    try {
      await requestDocument("/sheet-designer/game-association", {method: "DELETE"});
      await refreshGameAssociation();
      $("game-link-dialog").close();
    } catch (error) { message(error.message); }
  });
  if ($("livesheet")) $("livesheet").addEventListener("click", async () => {
    if (!await flushSave()) return;
    const tables = model.rows.flatMap((row) => row.blocks).filter((block) => block.type === "score_table");
    const trackers=model.rows.flatMap(row=>row.blocks).filter(block=>block.type==="tracker");
    const labels = tables.flatMap(scoreLabels);
    const totals = labels.filter((label) => calculationKind(label) === "total").length;
    const grandTotals = labels.filter((label) => calculationKind(label) === "grand-total").length;
    $("livesheet-summary").textContent = `${tables.length} score table${tables.length === 1 ? "" : "s"}, ${totals} Total row${totals === 1 ? "" : "s"}, and ${grandTotals} Grand Total row${grandTotals === 1 ? "" : "s"} recognized.`;
    $("livesheet-enabled").checked = Boolean(model.extensions?.[liveSheetExtension]?.enabled);
    $("livesheet-start").hidden = !model.extensions?.[liveSheetExtension]?.enabled;
    $("livesheet-summary").textContent += ` ${trackers.length} shared tracker${trackers.length===1?"":"s"} (host-controlled).`;
    $("livesheet-enabled").disabled = !tables.length && !trackers.length;
    if (!tables.length && !trackers.length) $("livesheet-enabled").checked = false;
    $("livesheet-dialog").showModal();
  });
  $("close-livesheet")?.addEventListener("click", () => $("livesheet-dialog").close());
  $("cancel-livesheet")?.addEventListener("click", () => $("livesheet-dialog").close());
  $("livesheet-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const enabled = $("livesheet-enabled").checked;
    commit((draft) => {
      draft.extensions ||= {};
      if (enabled) draft.extensions[liveSheetExtension] = {version: 1, enabled: true};
      else delete draft.extensions[liveSheetExtension];
      if (!Object.keys(draft.extensions).length) delete draft.extensions;
    });
    $("livesheet-dialog").close();
    $("livesheet").textContent = enabled ? "LiveSheet ready" : "LiveSheet";
  });
  $("close-new").addEventListener("click", () => $("new-dialog").close());
  $("cancel-new").addEventListener("click", () => $("new-dialog").close());
  $("close-open").addEventListener("click", () => $("open-dialog").close());
  $("new-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const document = await requestDocument("/sheet-designer/documents", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({title: $("new-title").value, page_size: $("new-size").value, orientation: $("new-orientation").value})
      });
      const template=root.querySelector("[data-new-template]").value;
      if(template!=="score_sheet"){
        (await logoTools).applyPaperTemplate(document,template,id);
        await requestDocument("/sheet-designer/document",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(document)});
      }
      activateDocument(document);
      $("new-dialog").close();
    } catch (error) { message(error.message); }
  });
  $("undo").addEventListener("click", () => { if (!history.length) return; future.push(clone(model)); model = history.pop(); restoreFinishedSize(); render(); queueSave(); });
  $("redo").addEventListener("click", () => { if (!future.length) return; history.push(clone(model)); model = future.pop(); restoreFinishedSize(); render(); queueSave(); });
  $("import-file").addEventListener("change", async (event) => {
    try {
      const imported = JSON.parse(await event.target.files[0].text());
      const document = await requestDocument("/sheet-designer/documents/import", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify(imported)
      });
      activateDocument(document);
      $("open-dialog").close();
    }
    catch (error) { message(`Import failed: ${error.message}`); }
    event.target.value = "";
  });

  $("start-new").addEventListener("click", () => $("new-sheet").click());
  $("start-open").addEventListener("click", showSheetLibrary);
  $("start-resume").addEventListener("click", async () => {
    try {
      activateDocument(await requestDocument("/sheet-designer/document"));
    } catch (error) {
      $("startup-message").hidden = false;
      $("startup-message").textContent = `Designer failed to load: ${error.message}`;
    }
  });

  requestDocument("/sheet-designer/documents").then(async (workspace) => {
    const current = workspace.documents.find((document) => document.id === workspace.current_id);
    $("resume-description").textContent = current ? current.title : "Continue the most recently used sheet.";
    $("start-resume").disabled = !current;
    if (current && new URLSearchParams(window.location.search).get("resume") === "1") {
      activateDocument(await requestDocument("/sheet-designer/document"));
    }
  }).catch((error) => {
    $("start-resume").disabled = true;
    $("resume-description").textContent = "Recent sheet unavailable";
    $("startup-message").hidden = false;
    $("startup-message").textContent = `Saved sheets could not be loaded: ${error.message}`;
  });
})();
