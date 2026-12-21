export function displayStorey(m) {
  if (m.name === 'Decke ueber Erdgeschoss') return 'Dachgeschoss';
  if (/^Decke ueber Keller$|^Daemmung Decke (Keller|Waschkueche)$/.test(m.name)) return 'Erdgeschoss';
  return m.geschoss === 'Grundstueck' ? 'Grundstück' : m.geschoss || 'ohne Zuordnung';
}
// Planned, not built (Pset_Planung.Geplant): one group "Geplant" per building,
// switched as a whole and hidden at start (filter.js).
export function isPlanned(m) { return Boolean(m?.psets?.Pset_Planung?.Geplant); }
// A WLAN measuring point that already carries a reading (Pset_Messpunkt.Gemessen_Datum).
export function isMeasured(m) { return Boolean(m?.psets?.Pset_Messpunkt?.Gemessen_Datum); }
const names = {IfcWall:'Wände', IfcSlab:'Decken und Böden', IfcRoof:'Dach', IfcBeam:'Balken', IfcColumn:'Stützen', IfcCovering:'Dämmung', IfcChimney:'Schornstein', IfcStairFlight:'Treppen', IfcMember:'Treppenholme', IfcRailing:'Geländer', IfcDoor:'Türen', IfcWindow:'Fenster', IfcOutlet:'Steckdosen', IfcSwitchingDevice:'Schalter', IfcLightFixture:'Beleuchtung', IfcCableSegment:'Leitungen', IfcPipeSegment:'Rohre', IfcDistributionChamberElement:'Schächte',IfcSensor:'Sensoren'};
Object.assign(names, {IfcBuildingElementProxy:'Vorwände und Verkleidungen', IfcCableCarrierSegment:'Kabelkanäle', IfcCommunicationsAppliance:'Netzwerkgeräte', IfcElectricFlowStorageDevice:'Stromspeicher', IfcJunctionBox:'Verteilerdosen', IfcSanitaryTerminal:'Sanitär', IfcSolarDevice:'Solaranlage', IfcSpaceHeater:'Heizkörper', IfcUnitaryControlElement:'Regelung', IfcValve:'Ventile', IfcDiscreteAccessory:'Erdung'});
Object.assign(names, {IfcBoiler:'Heizkessel', IfcTank:'Behälter', IfcPump:'Pumpen', IfcDuctSegment:'Abgas und Zuluft', IfcFilter:'Filter', IfcFlowMeter:'Zähler'});
// The building a component belongs to - its node under "Modell" (meta.gebaeude
// from projekt.kurzname: "Matzen", "Schulze"). The lot and the outdoor WLAN
// points belong to none; they hang under "Grundstück" directly.
export function buildingOf(m) {
  if (m.psets?.Pset_Grundstueck?.Art || m.geschoss === 'Grundstueck') return null;
  return m.gebaeude || 'Haus';
}
export function groupPath(m) {
  const lot = m.psets?.Pset_Grundstueck?.Art;
  if (lot) return [displayStorey(m), {Nachbargebaeude:'Nachbargebäude', Stellplaetze:'Stellplätze'}[lot] || lot];
  // A further building keeps its real storeys in its own subtree.
  if (isPlanned(m)) return ['Geplant', ...groupPath({...m, psets:{...m.psets, Pset_Planung:undefined}}).filter(l => l !== 'Einrichtung')];
  if (m.gebaeude_geschoss) return [m.gebaeude_geschoss, ...groupPath({...m, gebaeude_geschoss:undefined, geschoss:m.gebaeude_geschoss}).slice(1)];
  const category = m.typ === 'IfcFurniture' ? 'Einrichtung' : /Ifc(Wall|Slab|Roof|Beam|Column|Covering|Chimney|Stair|StairFlight|Door|Window|BuildingElementProxy)$/.test(m.typ) ? 'Baukörper' : 'Haustechnik';
  const board = m.psets?.Pset_Verteiler;
  if (board) return [displayStorey(m), 'Haustechnik', board.Name || 'Sicherungskasten'];
  if (m.psets?.Pset_Messpunkt) return [displayStorey(m), 'Haustechnik', 'WLAN-Messpunkte', isMeasured(m) ? 'gemessen' : 'offen'];
  const heating = m.psets?.Pset_Heizkoerper;
  const group = heating ? `Heizung ${heating.Raum || ''}`.trim() : m.psets?.Pset_Fotoeinrichtung?.Raum || (m.typ === 'IfcCovering' && m.art === 'FLOORING' ? 'Fußböden' : m.typ === 'IfcCovering' && m.art === 'SKIRTINGBOARD' ? 'Sockelleisten' : m.psets?.Pset_Sockelanstrich ? 'Sockelanstrich' : m.typ === 'IfcCovering' && m.art === 'CLADDING' ? 'Wandfliesen' : null) || names[m.typ] || (m.typ || 'Sonstige').replace(/^Ifc/, '');
  return [displayStorey(m), category, group];
}
export function buildTree(elements) {
  const root = {id:'Modell', label:'Modell', children:[], keys:[]};
  for (const e of elements) {
    let node = root; node.keys.push(e.key);
    const building = buildingOf(e.meta);
    for (const label of building ? [building, ...groupPath(e.meta)] : groupPath(e.meta)) {
      let child = node.children.find(c => c.label === label);
      if (!child) { child = {id:`${node.id}/${label}`, label, children:[], keys:[]}; node.children.push(child); }
      child.keys.push(e.key); node = child;
    }
    node.children.push({id:e.key, label:e.meta.name || 'Unbenanntes Bauteil', children:[], keys:[e.key]});
  }
  // Buildings in the order they come (the house first, it is loaded first),
  // the lot last; storeys top down inside each building.
  root.children.sort((a,b) => (a.label === 'Grundstück') - (b.label === 'Grundstück'));
  const rank = {Dachgeschoss:0, Obergeschoss:1, Erdgeschoss:2, Kellergeschoss:3};
  for (const building of root.children) {
    if (building.label === 'Grundstück') continue;
    // "Geplant" (planned parts) after the storeys.
    building.children.sort((a,b) => (a.label === 'Geplant') - (b.label === 'Geplant') || (rank[a.label]??4)-(rank[b.label]??4) || a.label.localeCompare(b.label,'de'));
    // In the house the DG is the upper floor - it is called "OG" there. A
    // building with a storey of that name keeps "Dachgeschoss".
    const dg = building.children.find(c => c.label === 'Dachgeschoss');
    if (dg && !building.children.some(c => c.label === 'Obergeschoss')) dg.display = 'DG / OG';
  }
  return root;
}
export function checkboxState(keys, hidden) {
  const visible = keys.filter(k => !hidden.has(k)).length;
  return {checked:visible === keys.length && visible > 0, mixed:visible > 0 && visible < keys.length};
}
