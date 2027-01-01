/** Relógio da recuperação: desconta suspensões longas e limita leitura/recargas sem reiniciar uploads. */
export class ObservationRecovery {
  constructor(clock=Date.now){this.clock=clock;this.lastAt=clock();this.elapsed=0;this.missing=false;this.refreshes=[];this.fingerprint=null;this.changedAt=clock();}
  tick(){
    const now=this.clock(),gap=Math.max(0,now-this.lastAt);this.lastAt=now;
    if(this.missing)this.elapsed+=gap>30000?Math.min(5000,gap):gap;
  }
  observe(state){
    this.tick();
    const value=JSON.stringify([state.phase,state.percent,state.cancel_available]);
    if(value!==this.fingerprint){this.fingerprint=value;this.changedAt=this.clock();}
    this.missing=false;this.elapsed=0;
  }
  lost(){this.tick();this.missing=true;}
  refreshAllowed(){
    const now=this.clock();this.refreshes=this.refreshes.filter(at=>now-at<60000);
    return this.refreshes.length<2&&now-(this.refreshes.at(-1)??this.changedAt)>=15000;
  }
  refreshed(){this.refreshes.push(this.clock());}
  staleProgress(){return this.clock()-this.changedAt>=30000;}
  delay(){return !this.missing?1500:this.elapsed<5000?1000:this.elapsed<15000?2000:this.elapsed<90000?5000:30000;}
  status(){return this.elapsed<90000?'recovering':'stale';}
}
