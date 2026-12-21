import {byStorey, hiddenElements, hiddenStoreys, hiddenTypes, model, meta, outsideStoreys, roomLabels, wallLabels, deviceLabels} from 'haus/state.js';
import {walkStoreySel} from 'haus/walk.js';
import {buildTree, checkboxState, displayStorey, isMeasured, isPlanned} from 'haus/tree.js';
import {setWlanStoreys} from 'haus/wlan.js';
import {setFunkStoreys} from 'haus/funk.js';
let elements = new Map();
const controls = [];
const expanded = new Set(['Modell','Modell/Matzen','Modell/Matzen/Erdgeschoss']);
// WLAN measuring points: those with a reading start hidden, they are done.
let pointsInitialised = false;
const POINT_SWITCHES = [['pointsOpen', false], ['pointsMeasured', true]];
// Planned parts (Pset_Planung.Geplant) start hidden; the switch "plannedShow"
// is their only way in - the tree buttons below leave them as they are.
let plannedInitialised = false;
function plannedKeys() {
  return [...elements.values()].filter(e => isPlanned(e.meta)).map(e => e.key);
}
function keepPlanned(change) {
  const hidden = plannedKeys().filter(k => hiddenElements.has(k));
  change();
  for (const k of hidden) hiddenElements.add(k);
}
function pointKeys(measured) {
  return [...elements.values()].filter(e => e.meta?.psets?.Pset_Messpunkt && isMeasured(e.meta) === measured).map(e => e.key);
}
export function renderLists(selectedStorey = '') {
  elements = new Map();
  model.traverse(o => {
    if (!o.isMesh) return;
    const key = o.userData.gid || o.uuid;
    if (!elements.has(key)) elements.set(key, {key, meta:meta[key] || {name:o.name, geschoss:o.userData.geschoss, typ:o.userData.gruppe}, meshes:[]});
    elements.get(key).meshes.push(o);
  });
  for (const e of elements.values()) {
    if (hiddenStoreys.has(e.meta.geschoss) || e.meshes.some(m => hiddenTypes.has(m.userData.gruppe))) hiddenElements.add(e.key);
  }
  hiddenStoreys.clear(); hiddenTypes.clear();
  if (!pointsInitialised) { for (const k of pointKeys(true)) hiddenElements.add(k); pointsInitialised = true; }
  if (!plannedInitialised) { for (const k of plannedKeys()) hiddenElements.add(k); plannedInitialised = true; }
  controls.length = 0;
  document.getElementById('types').replaceChildren(renderNode(buildTree([...elements.values()])));
  walkStoreySel.replaceChildren();
  [...byStorey.keys()].filter(k => !outsideStoreys.has(k)).sort().forEach(k => {
    const o = document.createElement('option'); o.value=k; o.textContent=k;
    if (k === selectedStorey || (!selectedStorey && /Erdgeschoss/i.test(k))) o.selected=true;
    walkStoreySel.append(o);
  });
  syncChecks();
}
function renderNode(node) {
  const wrapper=document.createElement('div'); wrapper.className='tree-node';
  const row=document.createElement('div'); row.className='tree-row';
  const branch=node.children.length>0;
  const toggle=document.createElement(branch?'button':'span'); toggle.className='tree-toggle';
  row.append(toggle);
  const label=document.createElement('label'); label.className='tree-label';
  const cb=document.createElement('input'); cb.type='checkbox';
  cb.onchange=()=>{ for(const key of node.keys) { if(cb.checked) hiddenElements.delete(key); else hiddenElements.add(key); } applyVisibility(); };
  const text=document.createElement('span'); text.textContent=node.display||node.label; text.title=node.label;
  label.append(cb,text); row.append(label);
  if(branch) {const count=document.createElement('span');count.className='count';count.textContent=node.keys.length;row.append(count);}
  wrapper.append(row); controls.push({cb,node});
  if(branch) {
    const children=document.createElement('div');children.className='tree-children';
    const update=()=>{const open=expanded.has(node.id);children.hidden=!open;toggle.textContent=open?'▾':'▸';toggle.setAttribute('aria-expanded',String(open));toggle.setAttribute('aria-label',`${node.label} ${open?'zuklappen':'aufklappen'}`);};
    toggle.type='button';toggle.onclick=()=>{expanded.has(node.id)?expanded.delete(node.id):expanded.add(node.id);update();};
    for(const child of node.children)children.append(renderNode(child));
    wrapper.append(children);update();
  }
  return wrapper;
}
function syncChecks(){
  for(const {cb,node} of controls){const s=checkboxState(node.keys,hiddenElements);cb.checked=s.checked;cb.indeterminate=s.mixed;}
  const planned=document.getElementById('plannedShow');
  if(planned){const keys=plannedKeys();const s=checkboxState(keys,hiddenElements);planned.checked=s.checked;planned.indeterminate=s.mixed;planned.disabled=keys.length===0;}
  for(const [id,measured] of POINT_SWITCHES){const cb=document.getElementById(id);if(!cb)continue;const keys=pointKeys(measured);const s=checkboxState(keys,hiddenElements);cb.checked=s.checked;cb.indeterminate=s.mixed;cb.disabled=keys.length===0;}
}
for(const [id,measured] of POINT_SWITCHES){
  const cb=document.getElementById(id);
  if(cb)cb.onchange=()=>{for(const k of pointKeys(measured)){if(cb.checked)hiddenElements.delete(k);else hiddenElements.add(k);}applyVisibility();};
}
{const cb=document.getElementById('plannedShow');
  if(cb)cb.onchange=()=>{for(const k of plannedKeys()){if(cb.checked)hiddenElements.delete(k);else hiddenElements.add(k);}applyVisibility();};}
export function applyVisibility(){
  if(!model)return;
  const visibleStoreys=new Set();
  for(const e of elements.values()){const visible=!hiddenElements.has(e.key);for(const mesh of e.meshes)mesh.visible=visible;if(visible)visibleStoreys.add(displayStorey(e.meta));}
  for(const group of [wallLabels,roomLabels,deviceLabels])for(const sprite of group.children){sprite.visible=sprite.userData.gid?!hiddenElements.has(sprite.userData.gid):visibleStoreys.has(sprite.userData.geschoss);}
  setWlanStoreys(visibleStoreys);
  setFunkStoreys(visibleStoreys);
  syncChecks();
}
// Neon storey view: everything above the given storey goes, the tree shows it.
const STOREY_RANK={Kellergeschoss:0,Erdgeschoss:1,Dachgeschoss:2};
export function showUpTo(storey){keepPlanned(()=>{hiddenElements.clear();if(storey)for(const e of elements.values())if((STOREY_RANK[displayStorey(e.meta)]??0)>STOREY_RANK[storey])hiddenElements.add(e.key);});applyVisibility();}
document.getElementById('showAll').onclick=()=>{keepPlanned(()=>hiddenElements.clear());applyVisibility();};
document.getElementById('showEG').onclick=()=>{keepPlanned(()=>hiddenElements.clear());for(const e of elements.values())if(displayStorey(e.meta)==='Dachgeschoss')hiddenElements.add(e.key);applyVisibility();document.getElementById('top').click();};
