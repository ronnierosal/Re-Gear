import type { TileView } from "./tile-source";
import type { Tile } from "./model";

/** Presentation of mounted adapters only; does not grant runtime capability. */
export const unavailableTestActions: Record<string,string> = {
  "switch-handheld": "Display integration pending",
  resolution: "Display integration pending",
};

// The tile publisher replaces the snapshot after any visible change, including
// expiry. Runtime actions and their live guards are applied separately in View.
const actionViews = new WeakMap<TileView, TileView>();

export function testBuildTiles(source:TileView):TileView {
  const cached = actionViews.get(source);
  if (cached) return cached;

  const quick=source.quick??[], egpu=source.egpu??[];
  // These cards launch WholeDockControl, which owns the current readiness
  // observation. An unavailable overview reading must not masquerade as the
  // action's gate before that guarded control opens.
  const compactDisconnect:Tile = {id:'disconnect',title:'Safe Disconnect',value:'Guarded',
    detail:'Open to evaluate current teardown conditions',tone:'warning'};
  const unavailable=(id:string,title:string):Tile=>({id,title,value:'Unavailable',detail:unavailableTestActions[id],tone:'unavailable'});
  const status=egpu.find(tile=>tile.id==='link');
  const view: TileView = {...source,
    performance:source.performance?.map(tile=>tile.id === "profile" ? {...tile,title:"Profile"} : tile),
    quick:quick.map(tile=>tile.id==='disconnect'?{...compactDisconnect,id:tile.id}:tile),
    egpu:[unavailable('switch-handheld','Switch to Handheld'),compactDisconnect,
      unavailable('resolution','Resolution'),{id:'egpu',title:'eGPU Status',value:status?.value??'Unknown',detail:egpu.filter(tile=>tile.id!=='disconnect').map(tile=>`${tile.title}: ${tile.value}. ${tile.detail}`).join(' · ')},
      {...compactDisconnect,id:'disconnect-sleep',title:'Disconnect eGPU & Sleep',detail:'Disconnect, prompt for physical unplug, then sleep after verified absence.'},
      {...compactDisconnect,id:'disconnect-shutdown',title:'Disconnect eGPU & Shut Down'}],
  };
  actionViews.set(source, view);
  return view;
}
