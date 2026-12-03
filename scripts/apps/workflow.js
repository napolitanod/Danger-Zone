import {dangerZone, zone} from '../danger-zone.js';
import {point, dimensionBoundary} from './dimensions.js';
import {EVENTS, EXECUTABLEOPTIONS, FVTTMOVETYPES, FVTTSENSETYPES, WORKFLOWSTATES, ZONEFORMOPTIONS} from './constants.js';
import {helper} from './helpers.js';


export class workflow {

    constructor(zone, trigger, event, options = {}) {
        this.active = true,
        this.executor = new executor(zone, options, this);
        this._options = options,
        this._id = foundry.utils.randomID(16),
        this._state = WORKFLOWSTATES.NONE,
        this.event = event,
        this.trigger = trigger
    };

    get danger(){
        return this.executor.data.danger
    }

    get plan(){
        return this.executor.plan
    }

    get previouslyExecuted(){
        return this.executor.previouslyExecuted
    }

    get title(){
        return this.zone.title
    }

    get zone(){
        return this.executor.data.zone
    }

    log(message, data){
        dangerZone.log(false,`${message} ${this.title}... `, {workflow: this, data:data});
    } 

    static async go(zone, trigger, event, options){
        const length = zone.trigger.loop ?? 1
        let delay = 0;
        for(let i=0; i < length; i++){
            options['previouslyExecuted'] = i ? true : false
            if(zone.trigger.delay.min > 0 || zone.trigger.delay.max > 0) {
                if(zone.trigger.operation === 'T'){
                    if(!i) delay = zone.delay()
                } else {
                    delay = zone.delay()
                }
            }
            if(options.extensionDelay) delay = delay + options.extensionDelay;
            options['delay'] = delay;
            const flow = new workflow(zone, trigger, event, options);
            flow.log(`Workflow ${zone.title} loop ${i+1} of ${length}...`, {zone: zone, event: event, trigger: trigger, options: options});
            zone.trigger.operation === 'Q' ? await flow.next() : flow.next()
        }
    }

    async next(nextState = WORKFLOWSTATES.INITIALIZE){
        if(!this.active){return this}
        this._state = nextState
        await this._next();
        if(!this.active){return this}
    }

    async _next(){
        switch(this._state) {
            case WORKFLOWSTATES.INITIALIZE:
                return this.next(WORKFLOWSTATES.EXECUTE)

            case WORKFLOWSTATES.EXECUTE:
                await this.executor.play()
                switch(this.executor.state){
                    case 0: 
                        return this.next(WORKFLOWSTATES.CANCEL)
                    case 1: 
                        return this.next(WORKFLOWSTATES.COMPLETE)
                    case 2: 
                        return this.next(WORKFLOWSTATES.INFORM)
                }

            case WORKFLOWSTATES.INFORM: 
                await this.executor.inform();
                return this.next(WORKFLOWSTATES.COMPLETE)

            case WORKFLOWSTATES.CANCEL: 
                this.active = false
                this.log('Zone workflow cancelled', {});
                return this

            case WORKFLOWSTATES.COMPLETE: 
                this.executor.done();
                this.active = false;
                return this.log('Zone workflow complete', {})
        }
    }
}

class plan {
    #manifest

    constructor(executor){
        this.current = {},
        this.elapsedTime = 0,
        this.executor = executor,
        this.ongoing,
        this.running = [],
        this.valid = true;
    }

    get manifest(){
        return this.#manifest
    }

    get title(){
        return this.executor.data.zone.title
    }

    _build(){
        const groups = [...new Set(this.executor.executables.map(e => e.delay))].sort((a, b) => {return a < b ? -1 : (a > b ? 1 : 0)}); 
        if(!groups.length) return
        this.setElapsedTime(groups[0]);
        for(const group of groups){
            this.manifest.set(`Dangers group ${group} delay`,[()=> {return this._newStep(group)}]);
            this.manifest.set(`Dangers group ${group}`,this.executor.executables.filter(e => e.delay === group).map(e => ()=> {return e.go()}));
        }
        if(this.elapsedTime > 0) this.setElapsedTime(0);
    }

    _clearRun(){
        this.running = []
    }

    async done(){
        const run = await Promise.all(this.running).then((r) => {return {success: true, result: r}}).catch((e) => {return {success: false, result: e}})
        run.success ? this.runReport(run.result) : this.errorReport(run.result)
        this._clearRun()
        return run.success
    }

    errorReport(report){
        console.log(`Danger Zone ${this.title} plan step execution failed ${report?.danger}...`, report)
    }

    initialize(){
        this.current = {}
        this.elapsedTime = 0
        this.#manifest = new Map
        this.running = []
        this.valid = true
        this.manifest.set("load", [() => {return this.executor.load()}]);
        this.manifest.set("ready", [() => {return this.executor.ready()}]);
        this.manifest.set("check", [() => {return this.executor.check()}]);
        this.manifest.set("data", [() => {return this.executor.setZoneData()}]);
        this.manifest.set("inform", [() => {return this.executor.inform()}]);
        if(!this.executor.data.clearBypass) this.manifest.set("wipe", [() => {return this.executor.wipe()}]);
        this.manifest.set("extension_pre", [()=> {return this.executor.extensionPre()}])
        this.manifest.set("delay", [()=> {return this.executor.delay()}])
        this.manifest.set("extension_same", [()=> {return this.executor.extensionConcurrent()}])
        this._build();
        this.manifest.set("extension_post", [()=> {return this.executor.extensionPost()}])
        this.ongoing = this.manifest.entries();
    }

    log(message, data){
        dangerZone.log(false,`${this.title} ${message}... `, data);
    }

    async _newStep(time){
        const del = time-this.elapsedTime;
        await helper.wait(time-this.elapsedTime);
        this.setElapsedTime(time)
        return {"danger": `Delay ${del} millisecond`, "data": this}
    }

    async runPlan(){
        this.current = this.ongoing.next();
        while (this.valid && !this.current.done) {
            const [k,v] = this.current.value
            for(const f of v){
                if(this.executor.state===1) {this.runStep(f())} else {break;}
            }
            this.valid = await this.done()
            this.current = this.ongoing.next();
        }
        return this.valid
    }

    runReport(run){
        for (const report of run){
            if(report) this.log(`plan step executed ${report?.danger}`, report?.data)
        }
    }

    runStep(f){
        this.running.push(f)
    }

    setElapsedTime(time){
        this.elapsedTime = time
    }
}

/**
 * 
 * 
 * 
 * Options 
 * ** provide overrides and other settings to the data, passed into the constructor
 * ** keys {
 * levels {
 *  target: {
 *      all: array //an array of all level ids to be used as the target levels by dangers and placeables which can be associated to more than 1 level
 *      single: 'string//a string for the level id to be used by dangers that generate a placeable that can only have 1 level.
 *      targeted: the final levels after targeting is complete, which typically occurs during boundary definition
 *      zone: string // whereas single is one of the targeted levels, zone is one of the zone levels, whether or not targeted
 *  }
 * }
 * location {
 *     coords: {x,y},
 *     elevation: int || z: int
 *  }
 * targets: array of tokens to target,
 * targetsLocked: boolean, indicating that targets passed in are targeted, not considering zone eligible 
 * }
 * 
 */
class executorData {
    constructor(zone, options, parent){
        this.id = foundry.utils.randomID(16),
        this.boundary = options.boundary ?? {},
        this.clearBypass = options.clearBypass ?? false,
        this._delay = options.delay,
        this.eligibleTargets = [],
        this.likelihoodResult = 100
        this.levelData = this.#normalizeLevelData(options.levels);
        this.location = options.location ? (new point(options.location.coords ?? {x: options.location.x, y: options.location.y}, options.location.elevation ?? options.location.z)) : {},
        this.offset = {
            x:{
                random: Math.random(),
                flipLocation: helper.biRandom()
            },
            y:{
                random: Math.random(),
                flipLocation: helper.biRandom()
            }
        },
        this._options = options,
        this.parent = parent,
        this.previouslyExecuted = options.previouslyExecuted ?? false,
        this.regionData = {
            shapes: []
        },
        this.save = {failed: options.save?.failed ?? [], succeeded: options.save?.succeeded ?? []},
        this._sources = options.sources ?? [],
        this.sources = [],
        this._sourceAreas = options.sourceAreas ?? [],
        this.sourceAreas = [],
        this.sourcesBlended = [],
        this.sourceLimit = zone.generateSourceCount(),
        this.targetDimensions,
        this.targets = options.targets ?? [],
        this.tokenMovement = [],
        this.twinBoundary = {},
        this.valid = true,
        this.validationMessage = '',
        this.zone = zone;
        this.targetQuantity = this.zone.targetQuantity();
        this.zoneBoundary,
        this.zoneEligibleTokens = [],
        this.zoneTokens = [];
        this.initializeSpawn()
    }

    //the boundary used when targeting
    

    get danger(){
        return this.zone.danger
    }


    get dualBoundaries(){
        return Object.keys(this.twinBoundary).length ? [this.boundary, this.twinBoundary] : [this.boundary]
    }

    get eligibleSources(){
        return this.zone.sources.filter(s => !this.sources.find(c => c.id === s.id))
    }

    get event(){
        return this.parent?.parent?.event ?? 'manual'
    }

    get flag(){
        return {[dangerZone.ID]: {[dangerZone.FLAGS.SCENETILE]: {zoneId: this.zone.id, trigger: this.event, type: this.zone.dangerId}}}
    }

    get hasFails(){
        return this.save.failed.length ? true : false
    }

    get hasDualBoundaries(){
        return (!this.dualBoundaries.length || this.dualBoundaries.length % 2) ? false : true 
    }

    get hasBoundary(){
        return (this.boundary?.type) ? true : false
    }

    get hasLocation(){
        return (Object.keys(this.location).length) ? true : false
    }

    get hasOverrideLevelTargets() {
        return Array.isArray(this._options?.levels)
            || Boolean(this._options?.levels?.target);
    }

    get hasSources(){
        return this.sources.length ? true : false
    }

    get hasSourceAreas(){
        return this.sourceAreas?.length ? true : false
    }

    get hasSuccesses(){
        return this.save.succeeded.length ? true : false
    }

    get hasTargets(){
        return this.targets.length ? true : false
    }

    get twinDanger(){
        return (this.zone.danger.hasTwinBoundary) ? true : false
    }

    /**
     * the level added by this danger
     */
    get levelAdded(){
        return this.levelData.added
    }

    /**
     * the levels associated to this danger's targeting
     */
    get levels(){
        return this.levelData.target.all
    }

    
    /**
     * the levels targeted during boundary selection
     */
    get levelsTargeted(){
        return this.levelData.target.targeted
    }

    /**
     * Names of the levels associated with this danger's targeting
     */
    get levelsNames(){
        return helper.getLevelsNames(this.scene, this.levels)
    }
    
    /**
     * For documents created that an only have one level, use this
     */
    get levelSingle(){
        return this.levelData.target.single
    }

    /**
     * For documents created that an only have one level, use this for the random zone level
     */
    get levelSingleZone(){
        return this.levelData.target.zone
    }

    get likelihoodMet(){
        return this.likelihoodResult <= this.zone.trigger.likelihood
    }
    
    get saveFailed(){
        return this.save.failed
    }

    get saveSucceeded(){
        return this.save.succeeded
    }

    get scene() {
       return game.scenes.get(this.zone.scene.sceneId)
    }

    get sceneBoundary(){
        return {
            x: {min: this.scene.dimensions.sceneX, max: this.scene.dimensions.sceneX + this.scene.dimensions.sceneWidth - this.scene.dimensions.size},
            y: {min: this.scene.dimensions.sceneY, max: this.scene.dimensions.sceneY + this.scene.dimensions.sceneHeight - this.scene.dimensions.size }
        }
    }

    get sceneLevelNames(){
        return helper.sceneLevelsNames(this.scene)
    }

    get sceneTokens() {
        return this.scene.tokens.contents
    }

    get range(){
        return this.scene.dimensions.distance * Math.max(this.targetDimensions.w, this.targetDimensions.h)
    }

    get targetBoundary(){
        return this.boundary
    }

    get zoneLevelTargets(){
        //should default to 'all' but that is not yet implemented
        return this.zone.target.levels ?? 'any'
    }

    /**
     * Creates a whispered chat to the GM with details on the trigger, danger, target range, and tokens targeted
     */
    about() {
        if(game.user.isActiveGM && game.settings.get(dangerZone.ID, 'chat-details-to-gm')) {   
            let tokenTargets
            const minTarget = this.zone.target.quantity?.min ?? 1
            const maxTarget = this.zone.target.quantity?.max ?? 1

            if(this.zone.target.all){
                tokenTargets = 'Hits all eligible tokens'
            } else if(minTarget < maxTarget ){
                tokenTargets = `Hits between ${minTarget} and ${maxTarget} eligible tokens`
            } else {
                tokenTargets = `Hits ${minTarget} eligible tokens`
            }

            let content =
                `<div class="danger-zone-chat-message-title"><i class="fas fa-radiation"></i> Danger Zone Workflow Details</div><div class="danger-zone-chat-message-body">
                <div><label class="danger-zone-label">Danger:</label><span> ${this.danger.name}</span></div>
                <div><label class="danger-zone-label">Zone levels:</label><span> ${this.levelsNames}</span></div>
               <div><label class="danger-zone-label">Eligible zone tokens:</label><span> ${this.zoneEligibleTokens.map(t => `@UUID[${t.uuid}]{${t.name}}`)}</span></div>
                <div><label class="danger-zone-label">Trigger:</label><span> ${game.i18n.localize(EVENTS[this.event]?.label)}</span></div>
                <div><label class="danger-zone-label">Likelihood:</label><span> ${this.zone.trigger.likelihood}</span> <label class="danger-zone-label">Likelihood result:</label><span> ${this.likelihoodResult}</span></div>
                <div><label class="danger-zone-label">Targeting:</label><span> ${this.zone.target.always ? 'Must target a location with a token' : 'Can target any location in zone'}. ${tokenTargets} at location.</span></div>
                `;
            if(this.hasBoundary){
                let stretch = ''

                if(this.boundary.stretch?.type) {
                    stretch =`<div><label class="danger-zone-label">Stretch:</label><span> ${ game.i18n.localize(ZONEFORMOPTIONS.STRETCH[this.boundary.stretch?.type])}</span></div>`
                }

                content += `
                <div><label class="danger-zone-label">Danger dimensions:</label><span> w${this.targetDimensions?.w}  h${this.targetDimensions?.h}  d${this.targetDimensions?.d}${this.zone.dimensions.bleed ? ' (bleed)' : ''}</span></div>
                <div><label class="danger-zone-label">Target location start:</label><span> ${this.boundary.infoBoundaryStart}</span></div>
                <div><label class="danger-zone-label">Target location end:</label><span> ${this.boundary.infoBoundaryEnd}</span></div>
                ${stretch}
                <div><label class="danger-zone-label">Target level:</label><span> ${this.boundary.levelsNames}</span></div>
                <div><label class="danger-zone-label">Eligible targets:</label><span> ${this.eligibleTargets.map(t => `@UUID[${t.uuid}]{${t.name}}`)}</span></div>
                <div><label class="danger-zone-label">Hit targets:</label><span> ${this.targets.map(t => `@UUID[${t.uuid}]{${t.name}}`)}</span></div></div>`
            } 
            if(!this.valid){
                content += `<div><span>Validation checks failed. ${this.validationMessage}</span></div>`
            }
            ChatMessage.create({
                content: content,
                whisper: [game.user.id]
            },{chatBubble : false})
        }
    }

    async checkLikelihood() {
        if(this.zone.trigger.likelihood < 100){
            const roll = await helper.rollLikelihood();
            this.likelihoodResult = roll.result;
        }
        return this.likelihoodMet
    }

    fillSources(){
        this._setSources(true);
    }

    fillSourceAreas(){
        this.setSourceAreas(true)
        this.setBlendedSources(true) 
    }

    async highlightBoundary(override = false){
        if(this.hasBoundary && game.user.isActiveGM && (override || game.settings.get(dangerZone.ID, 'display-danger-boundary'))){
            this.boundary.highlight({id: this.id, color: 16711719})
            await helper.wait(1000)
            this.boundary.destroyHighlight(this.id);
        }
    }

    informLikelihood(){
        console.log(`Zone likelihood of ${this.zone.trigger.likelihood} was${this.likelihoodMet ? '' : ' not'} met with a roll of ${this.likelihoodResult}`)
    }

    initializeSpawn(){
        this.spawn = {
            mutate: false,
            tokens: []
        }
    }

    
    insertSaveFailed(failed){
        this.save.failed = failed?.length ? this.save.failed.concat(failed.filter(t => !this.save.failed.find(tg => tg.id === t.id))) : [];
    }

    insertSaveSucceeded(success){
        this.save.succeeded = success?.length ? this.save.succeeded.concat(success.filter(t => !this.save.succeeded.find(tg => tg.id === t.id))) : [];
    }

    insertSources(sources){
        this._sources = sources?.length ? this.sources.concat(sources.filter(t => !this.sources.find(tg => tg.id === t.id))) : [];
    }

    insertTargets(targets){
        this.targets = targets?.length ? this.targets.concat(targets.filter(t => !this.targets.find(tg => tg.id === t.id))) : [];
    }

    #normalizeLevelData(levels = {}) {
        const input = Array.isArray(levels) ? {} : (levels ?? {});
        const target = Array.isArray(levels)
            ? {all: levels}
            : (input.target ?? {});

        return {
            added: input.added ?? '',
            target: {
                all: Array.isArray(target.all) ? [...target.all] : [],
                single: target.single ?? '',
                targeted: Array.isArray(target.targeted) ? [...target.targeted] : [],
                zone: target.zone ?? ''
            }
        };
    }

    /**
     * Prompts user for the boundary, which then records that boundary to the zone as part of the final call
     * Final method also sets boundary eligible targets
     */
    async promptBoundary(){ 
        const choice = await this.zone.promptTemplate()
        if(!choice) {
            this.valid = false
            this.validationMessage = game.i18n.localize("DANGERZONE.alerts.user-selection-exited")
            return ui.notifications?.warn(game.i18n.localize("DANGERZONE.alerts.user-selection-exited"));
        }
        //set the override location on the data
        this.location = new point(
            choice.coords,
            choice.elevation
        )

        //set the override levels on the data
        const choiceLevels = choice.levels ?? []
        const zoneLevels = helper.filterLevels(this.scene, {output: 'ids', filterIds: this.zone.levels})

        this.setTargetLevels(choiceLevels, zoneLevels);
        this.levelData.target.zone = helper.pickRandom(zoneLevels);
        
        const choiceSingleArray = choiceLevels.length ? choiceLevels : zoneLevels        
        Object.assign(this.levelData.target, {
                targeted: choiceLevels,
                single: helper.pickRandom(choiceSingleArray),
                zone: helper.pickRandom(zoneLevels)
            });
    }



    /**
     * Iterates over the possible target grids within the zone, seeking one to target
     * @returns nothing returned, but sets the boundary and eligible target list
     */
    randomBoundary() {

        const tokens = this.targets.length ? this.targets : this.zoneEligibleTokens

        const options = {
            bleed: this.zone.dimensions.bleed,
            levels: this.levels,
            stretch: this.zone.scene.zoneBoundaryOptions.stretch,
            units: this.targetDimensions
        }

        //if targets are already known, that is the pool for target, 
        // else when the zone is set to always target a token, add the tokens that are eligible to be targeted within the zone boundary
        if(this.targets.length || this.zone.target.always){
            options.documents = tokens
        } 
        
        dangerZone.log(false, `Generating random target boundary`, {data: this, options, tokens})

        const b = this.zoneBoundary.getRandomBoundary(options)

        if(!b) return

        this.setTargetLevels(b.levels)

        //include scene tokens for re-assessment to account for stretch
        //stretch is done here to ensure original targeting selects a grid in the zone if targets a token is checked
        //from there, the stretch is applied and then from that group, tokens are targeted
        let tokenTargets
        if(options.stretch?.type) {
            const tokenUniverse = this.targets.length ? this.targets : this.sceneTokens

            //refactor the eligible tokens
            tokenTargets = this.zone.tokensInZone(
                tokenUniverse, 
                {stretch: options.stretch}
            )
            dangerZone.log(false, `Stretched zone eligible tokens selected...`, {eligible: tokenUniverse, targetable: tokenTargets, stretch: options.stretch})
        }
        else {
            tokenTargets = tokens
        }

        //the target zone also has to be stretched
        this.eligibleTargets = b.tokensIn(tokenTargets, {stretch: options.stretch})

        //set the boundary to the passed or final test boundary
        this.boundary = b;

        //set the twin boundary if there is one remaining to pull and danger involves twinning
        if(this.hasDualBoundaries) {
            this.twinBoundary = this.zoneBoundary.getRandomBoundary({units: options.units, levels: b.levels})

            //if twin boundary cannot be found, assign the boundary as twin
            if(!this.twinBoundary){
                this.twinBoundary = b
            }
        }
    }


    async set(asRun = true){
        //Sets the zone boundary, the zone tokens (scene tokens that are in zone), and the zone eligible tokens
        this.setZone();

        if(!this.valid) return

        //set the levels for the executor data
        this.setLevels();

        //set the target boundary and the eligible tokens
        //also sets the twin boundary
        await this.setBoundary(asRun)

        //perform data validations here because the currently only involve boundary validations
        this.validate()

        if(!this.valid) return

        //populate executor source data
        this._setSources();

        //set the targets
        this.setTargets()
    }
    
    async setBoundary(asRun = false) {

        //if a boundary is already present, set the tokens in that boundary as eligible targets
        if(this.hasBoundary) return this.setBoundaryEligibleTargets();

        //if this involves a prompt at this point, then prompt for boundary. This will set a location, which moves to next step.
        if(asRun && this.zone.target.choose.enable) {
            await this.promptBoundary();
            if(!this.valid) return
        }

        //if location is present, set the boundary using the location. This also sets eligible targets
        if(this.hasLocation) return this.setLocationBoundary();

        //default is to pull a random boundary and assign eligible targets
        this.randomBoundary()
    }

    /**
     * Adds levels for the zone to the execution data as an array of ids and a single random selected one
     * Uses settings from zone Targetting
     */
    setLevels(){
        
        const targetData = this.levelData.target

        //levels are already determined - were passed in. Check to ensure the singletons are populated
        if(this.hasOverrideLevelTargets) {
            if(!targetData.single || !targetData.zone) {
                const zoneLevels = helper.filterLevels(this.scene, {output: 'ids', filterIds: this.zone.levels})
                
                if(!targetData.zone) {
                    targetData.zone = helper.pickRandom(zoneLevels);
                }

                if(!targetData.single){
                    const choiceLevels = targetData.targeted.length
                        ? targetData.targeted
                        : targetData.all;

                    const choiceSingleArray =  
                        choiceLevels.length
                        ? choiceLevels
                        : zoneLevels;

                    targetData.single = helper.pickRandom(choiceSingleArray)
                }
            }
            return        
        }

        //if the current level is not a zone level, throw the validation error. Set the array to prevent other errors before the plan is abandoned
        if(this.zoneLevelTargets === 'current') {
            if(!this.zone.levelCurrent) {
                this.valid = false
                this.validationMessage = 'Zone only triggers when GM is viewing the level. The current level viewed by the GM is not a zone level.'
                targetData.all = []
            } else {
                //else set the zone to the current viewed zone
                targetData.all = [this.zone.levelCurrent] 
            }
        }
        //else set the target levels to the zone levels, which may mean all the scene levels if there are no zone levels specified.
        else {
            targetData.all = this.zone.levels.length ? this.zone.levels : helper.filterLevels(this.scene, {output: 'ids'})
        }

        //set the single and zone levels to random picks from the array of all levels. The targeted levels will be set during boundary selection, which may be a subset of the all levels.
        targetData.single = helper.pickRandom(targetData.all)
        targetData.zone = helper.pickRandom(targetData.all)
    }

    
    /**
     * Sets the boundary for that executor target using location data passed into the class, typically when the constructor is created
     */
    setLocationBoundary(){
        const {exclude, limit, stretch} = this.zone.scene.zoneBoundaryOptions;

        //boundary options
        const options = {
            exclude, 
            limit, 
            stretch,
            levels: this.levelData.target.targeted
        }

        const {coords, elevation} = this.location;
        const depth = this.targetDimensions.d

        //generate boundary from the location coordinates
        this.boundary = dimensionBoundary.locationToBoundary(
            coords, 
            {bottom: elevation, top: elevation + depth}, 
            this.targetDimensions, 
            this.scene,
            options
        );

        //fill in the eligible targets
        this.setBoundaryEligibleTargets();
    }
    

    /**
     * Populates the different source data stored on this executor data class
     * @param {boolean} fill //true = insert more into the existing array. false = replace existing array
     */
    _setSources(fill = false){

        //sets the executors token sources
        this.setTokenSources(fill);

        //sets the executors source areas
        this.setSourceAreas(fill);

        //blends the source areas with the source tokens
        this.setBlendedSources(fill);
    }


     /**
     * sets this executor data's sourcesBlended, which combines tokens and source areas, sticking within the limit
     * @param {boolean} fill //true = new sources are added to existing array. false = any existing sources are replaced entirely by new
     */
    setBlendedSources(fill = false){
        const all = this.sourceAreas.concat(this.sources.filter(s => !this.sourceAreas.find(a => a.id === s.id)))
        if (this.sourceLimit === -1 || all.length <= this.sourceLimit) {this.sourcesBlended = all} 
        else if(!fill){this.sourcesBlended = helper.limitArray(helper.shuffleArray(all),this.sourceLimit)} 
        else {
            const fillCount = this.sourceLimit - all.length;
            if(fillCount) this.sourcesBlended = this.sourcesBlended.concat(helper.limitArray(helper.shuffleArray(all),fillCount))
        }
    }



    /**
     * takes the eligible zone tokens and selects those that are in this executor boundary and sets those as the eligible targets
     * The tokensIn does check for level criteria
     */
    setBoundaryEligibleTargets(){
        this.eligibleTargets = !this.hasBoundary ? [] : this.boundary.tokensIn(this.zoneEligibleTokens);
    }


    setLevelAdded(level){
        this.levelData.added = level
    }


    /**Sets the override levels for the executor, which will be used for targeting and other level related operations
     * 
     * @param {array} levels 
     */
    setOverrideLevels(levels){
        this._options.levels = levels;
        this.levelData = this.#normalizeLevelData(levels);
    }


    /**After targeting is complete, updates the level data so the zone targeted is what is passed into the parts
     * 
     * @param {array} levels 
     * @param {array} fallbackLevels 
     */
    setTargetLevels(levels, fallbackLevels = []) {
        const targeted = Array.isArray(levels) ? [...new Set(levels)] : [];
        const fallback = Array.isArray(fallbackLevels) ? fallbackLevels : [];
        const choices = targeted.length ? targeted : fallback;
        const currentSingle = this.levelData.target.single;

        this.levelData.target.targeted = targeted;
        this.levelData.target.single =
            choices.includes(currentSingle)
                ? currentSingle
                : helper.pickRandom(choices);
    }


    /**
     * sets this executor data's token sources
     * @param {boolean} fill //true = new sources are added to existing array. false = any existing sources are replaced entirely by new
     */
    setTokenSources(fill = false){

        //if the sources were passed into the constructor, then set the sources to those
        if(this._sources.length) {
            this.sources = this._sources
        }

        //if the source limit is not set or cannot be exceed by the max sources, then set sources to all eligible sources
        else if (this.sourceLimit === -1 || this.zone.sources.length <= this.sourceLimit) {
            this.sources = this.zone.sources
        }

        //if not additive (if full replace), then set the sources up to the source limit
        else if(!fill){
            this.sources = helper.limitArray(helper.shuffleArray(this.zone.sources),this.sourceLimit)
        } 

        //if additive, then add in more sources until the limit is reached
        else {
            const fillCount = this.sourceLimit - this.zone.sources.length;
            if(fillCount) this.sources = this.sources.concat(helper.limitArray(helper.shuffleArray(this.eligibleSources),fillCount))
        }
    }

    /**
     * sets this executor data's  source areas
     * @param {boolean} fill //true = new sources are added to existing array. false = any existing sources are replaced entirely by new
     */
    setSourceAreas(fill = false){

        //if the sources were passed into the constructor, then set the sources to those
        if(this._sourceAreas.length){
            this.sourceAreas = this._sourceAreas
        }
        else {
            let area;
            if(this.zone.source.area === 'A') {
                area = this.sources
            }

            else {
                const ar = this.zone.sourceArea;
                area = ar.documents;
            } 

            //if the source limit is not set or cannot be exceed by the max sources, then set sources to all eligible sources
            if (this.sourceLimit === -1) {
                this.sourceAreas = area
            }

            //if not additive (if full replace), then set the sources up to the source limit
            else if(!fill){
                this.sourceAreas = helper.limitArray(helper.shuffleArray(area),this.sourceLimit)
            } 

            //if additive, then add in more sources until the limit is reached
            else {
                const fillCount = this.sourceLimit - this.sourceAreas.length;
                if(fillCount) this.sourceAreas = this.sourceAreas.concat(helper.limitArray(helper.shuffleArray(area.filter(s => !this.sourceAreas.find(c => c.id === s.id))),fillCount))
            }
        }
        if(!this.sourceAreas) this.sourceAreas = []
    }

    
    /**Sets the targets for the executor
     * 
     */
    setTargets(){
        let tokenPool

        //if has targets, then just return 
        if (this.hasTargets) {

            //if targets are locked, return and use those
            if(this._options.targetsLocked) return

            tokenPool = this.targets.filter(t => this.eligibleTargets.some(e => e.id === t.id))
        } else {
            tokenPool = this.eligibleTargets
        }

        //initialize
        this.targets = []
        
        //if targets all tokens, set targets to all eligible tokens
        if(this.zone.target.all) {
            this.targets.push(...tokenPool) 
        } 
        
        //else return from the random target quantity
        else if(tokenPool.length >= 1){

            //shallow copy then shuffle then slice
            const shuffled = [...tokenPool].sort(() => 0.5 - Math.random());
            const targets = shuffled.slice(0, this.targetQuantity);
            this.targets.push(...targets);
        }    
        
    }



    /**Sets the dimensions used for targeting, which is based on the danger else boundary when danger has no value for h,w,d
     * 
     */
    setTargetDimensions(){
        const units= this.danger.dimensions.units;
        const grid = this.zoneBoundary.gridDimensions;

        this.targetDimensions = {
            w: units.w < 1 ? grid.w : units.w,
            h: units.h < 1 ? grid.h : units.h,
            d: units.d < 1 ? Math.abs(this.zoneBoundary.elevation.top - this.zoneBoundary.elevation.bottom) : units.d
        };
    }


    /**
     * sets the executors zone boundary, zone tokens, and the eligible tokens in the zone
     */
    setZone(){
        this.zoneBoundary = this.zone.zoneBoundary;

        //confirm the zone boundary is valid
        //this is hack code to be cleaned up- should be handled in this class's validate 
        this.valid = this.zoneBoundary.validate()
        if(!this.valid) {
            this.validationMessage = 'The zone boundary is not valid. This is often due to incorrect region association (e.g. region associated with zone no longer exists) or zone source settings where one or more required sources is not present in the zone.'
            return
        }
        this.setTargetDimensions()
        this.zoneTokens = this.zoneBoundary.tokensIn(this.sceneTokens);
        this.zoneEligibleTokens = this.zone.zoneEligibleTokens(this.zoneTokens);
    }


    updateBoundary(boundary){
        this.boundary = boundary ?? {}
        this.setBoundaryEligibleTargets();
    }

    updateLocation(location){
        this.location = location ? new point({x: location?.x ?? 0, y: location?.y ?? 0}, location?.elevation) : {}
    }

    updateSaveFailed(saves){
        this.save.failed = saves?.length ? saves : [] 
    }

    updateSaveSucceeded(saves){
        this.save.succeeded = saves?.length ? saves : [] 
    }

    updateSpawn(tokens){
        this.spawn.mutate = true;
        this.spawn.tokens = tokens;
    }

    updateSources(sources){
        this._sources = sources?.length ? sources : []
        this.sources = this._sources
    }

    updateTargets(targets){
        this.targets = targets?.length ? targets : [];
    }

    /**
     * Perform a validation of the data to ensure it is ready for use 
     * Set to invalid should an issue be encountered
     */
    validate(){
        //throw validation error if boundary is not set    
        if(!this.hasBoundary) {
            this.validationMessage = 'A target boundary could not be found within the zone.'
            return this.valid = false
        }
        //test the boundary
        if(!this.boundary.validate()) {
            this.validationMessage = 'The target boundary failed validation for elevation or having 0 area.'
            return this.valid = false
        }
    }
}

export class executor {
    constructor(zone, options = {}, parent = {}) {
        this.data = new executorData(zone, options, this),
        this.executable = {},
        this.parts = [],
        this.promises = {load: []},
        this.state = 1,
        this.parent = parent;
        this.plan = new plan(this);
    }

    async #initialize(){
        for(let [name,part] of this.data.danger.parts){
            let be;
            switch(name){
                case 'effect': 
                    be = new activeEffect(part, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'audio': 
                    be = new audio(part, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'combat': 
                    be = new combat(part, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'foregroundEffect': 
                    be = new primaryEffect(this.danger.foregroundEffect, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'ambientLight': 
                    be = new ambientLight(this.danger.ambientLight, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'canvas': 
                    be = new Canvas(this.danger.canvas, this.data, name, EXECUTABLEOPTIONS[name]);
                    break;
                case 'damage': 
                    be = new damageToken(this.danger.damage, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'lastingEffect': 
                    be = new lastingEffect(this.danger.lastingEffect, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'level': 
                    be = new level(this.danger.level, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'macro': 
                    be = new macro(this.danger.macro, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'mutate': 
                    be = new mutate(this.danger.mutate, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'backgroundEffect': 
                    be = new secondaryEffect(this.danger.backgroundEffect, this.data, name, EXECUTABLEOPTIONS[name]);
                    break;
                case 'item': 
                    be = new item(this.danger.item, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'region': 
                    be = new region(this.danger.region, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'rolltable': 
                    be = new rolltable(this.danger.rolltable, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'save': 
                    be = new save(this.danger.save, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'sourceEffect': 
                    be = new sourceEffect(this.danger.sourceEffect, this.data, name, EXECUTABLEOPTIONS[name]);
                    break;
                case 'scene': 
                    be = new scene(this.danger.scene, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'sound': 
                    be = new sound(this.danger.sound, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'warpgate': 
                    be = new spawn(this.danger.warpgate, this.data, name, EXECUTABLEOPTIONS[name]);
                    break;
                case 'tokenMove': 
                    be = new tokenMove(this.danger.tokenMove, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'tokenEffect': 
                    be = new tokenEffect(this.danger.tokenEffect, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'tokenSays': 
                    be = new tokenSays(this.danger.tokenSays, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break;
                case 'wall': 
                    be = new wall(this.danger.wall, this.data, name, EXECUTABLEOPTIONS[name]); 
                    break; 
                case 'weather': 
                    be = new weather(this.danger.weather, this.data, name, EXECUTABLEOPTIONS[name]);
                    break;
            }
            if(be) await this.reconcile(name, be);
        }
        await this.reconcile('flavor', new flavor(this.zone.flavor, this.data, 'flavor', EXECUTABLEOPTIONS['flavor'])); 
    }

    get boundary(){
        return this.data.hasBoundary ? this.data.boundary : ''
    }

    get danger(){
        return this.zone.danger
    }

    get eligibleTargets(){
        return this.data.eligibleTargets
    }

    get executables(){
        return this.parts.filter(e => e.has)
    }

    get hasSave(){
        return this.executable.save ? true : false
    }

    get hasSourcing(){
        return (this.zone.hasSourceTokenDefined || this.executables.find(e => e.hasSourcing)) ? true : false
    }

    get hasSourceToTarget(){
        return false
    }

    get hasTargeting(){
        return (this.hasSave || this.executables.find(e => e.hasTargeting)) ? true : false
    }

    get partsWithFile(){
        return this.parts.filter(p => p.hasFileData)
    }

    get previouslyExecuted(){
        return this.data.previouslyExecuted
    }

    get saveFailed(){
        return this.data.saveFailed
    }

    get saveSucceeded(){
        return this.data.saveSucceeded
    }

    get sourceAreas(){
        return this.data.sourceAreas
    }

    get sources(){
        return this.data.sources
    }

    get targets(){
        return this.data.targets
    }

    get wipeables(){
        return this.executables.filter(e => e.wipeable)
    }

    get zone(){
        return this.data.zone
    }

    get zoneEligibleTokens(){
        return this.data.zoneEligibleTokens
    }

    async check(){
        if(!this.data.danger) return this.state = 0
        const cont = await this.data.checkLikelihood()
        if(!cont) {
            this.data.informLikelihood();
            this.state = 2;
        }
        return this.report('Check');
    }

    async delay(){
        if(this.data._delay) await helper.wait(this.data._delay)
    }

    async done(){
        this.data.previouslyExecuted = true;
    }

    async extensionPre(){
        await this.extensionSequence('-1')
        return this.report('Pre Extensions')
    }

    async extensionConcurrent(){
        this.extensionSequence('0')
        return this.report('Concurrent Extensions')
    }

    async extensionPost(){
        await this.extensionSequence('1')
        return this.report('Post Extensions')
    }

    async extensionSequence(stage){
        if(!this.zone.extensions) return
        const ar = this.zone.extensions.filter(e => e.sequence === stage);
        const promises = [];
        for(let ex of ar){
            if(ex.once && this.previouslyExecuted) {
                dangerZone.log(false,'Extension triggers only once, bypassing on triggering zone loops', {extension: ex})
                continue;
            }
            const znlist = dangerZone.getExtendedZones(this.data.scene.id);
            const zn = znlist.find(z => z.id === ex.zoneId);
            if(!zn){
                dangerZone.log(false,'Extension does not return a valid zone on the executor scene', {extension: ex, zones: znlist})
                continue;
            }
            if(ex.once && this.previouslyExecuted) {
                dangerZone.log(false,'Extension triggers only once, bypassing on triggering zone loops', {extension: ex})
                continue;
            }
            if(['S', 'R', 'P'].includes(ex.interaction)){//identify those zones that are on scene (and not global or dangers)
                const sceneZoneIds = dangerZone.getAllZonesFromScene(this.data.scene.id, {enabled: false, typeRequired: true}).map(m => m.id)
                if(!sceneZoneIds.includes(zn.id) || (ex.interaction === 'S' && !sceneZoneIds.includes(this.zone.id))){
                    console.log(`Zone extension uses a global zone or a zone that is not part of this scene.`)
                    continue;
                }
            }
            if(ex.likelihood < 100){
                const roll = await helper.rollLikelihood();
                dangerZone.log(false,'Extension likelihood result', {extension: ex, roll: roll})
                if(roll.result > ex.likelihood) {
                    console.log(`Zone extension likelihood of ${ex.likelihood} was not met with a roll of ${roll.result}`)
                    continue;
                }
            }
            let sourceRegionId = this.zone.scene.region?.id ?? '', targetRegionId = zn.scene.region?.id ?? '';            
            switch(ex.interaction){
                case 'A':
                    if(!zn.enabled) promises.push(zn.toggleZoneActive())
                    break;
                case 'D':
                    if(zn.enabled) promises.push(zn.toggleZoneActive())
                    break;    
                case 'G':
                    promises.push(zn.toggleZoneActive())
                    break;  
                case 'P':
                    promises.push(zn.updateRegion(sourceRegionId))
                    break; 
                case 'R':
                    if(this.data.regionData.shapes.length) promises.push(zn.addShapesToRegion(this.data.regionData.shapes))
                    break; 
                case 'S':
                    promises.push(zn.updateRegion(sourceRegionId))
                    promises.push(this.zone.updateRegion(targetRegionId))
                    break; 
                case 'T':
                    promises.push(this.extensionTrigger(ex, zn))
                    break;
            }             
        }
        await Promise.all(promises);
    }

    async extensionTrigger(extension, zn){
        const ops = {};
        if(extension.boundary) ops.boundary = this.data.boundary;
        if(extension.levels) ops.levels = this.data.levelData;
        if(extension.target) ops.targets = this.data.targets;
        if(extension.save) ops.save = this.data.save;
        if(extension.source) ops.sources = this.data.sources;
        if(extension.clear) ops.clearBypass = true;
        if(extension.delay?.min || extension.delay?.max) ops.extensionDelay = zone.delay(extension.delay)
        await workflow.go(zn, 'zone', 'extension', ops)
    }
 
    async inform(){
        this.data.highlightBoundary()
        this.data.about();
        return this.report('Inform');
    }

    async initialize(){
        await this.#initialize();
        this.plan.initialize();
    }

    async load(){
        if(this.previouslyExecuted) return true
        const promises = this.partsWithFile.map(p => p.load());
        await Promise.all(promises).then((results) => {return results.filter(r => r)}).catch((e) => {return console.log('Danger Zone file caching failed.')});
        return this.report('Load')
    }

    async play(){
        await this.initialize();
        await this.plan.runPlan()
    }

    async ready(){
        this.state = await Promise.all(this.promises.load).then(() => {return 1}).catch((e) => {return 0});
        return this.report('Ready')
    }

    async reconcile(name, part){
        if(part.has){
            await part.initialize();
            this.parts.push(part);
            this.executable[name] = part;
        }
    }

    report(title){
        return {"danger": title, "data": this}
    }

    async reset(){
        this.data = new executorData(this.data.zone, {}),
        await this.set()
    }

    clearBoundary(options={}){
        if(options.clearTargets) this.clearTargets();
        if(options.clearLocation) this.clearLocation()
        this.data.updateBoundary()
    }

    clearLocation(){
        this.data.updateLocation();
    }

    clearSaveFailed(){
        this.data.updateSaveFailed()
    }

    clearSaveSucceeded(){
        this.data.updateSaveSucceeded()
    }

    clearSources(){
        this.data.updateSources()
    }

    clearTargets(){
        this.data.updateTargets()
    }

    async highlightBoundary(override = false){
        await this.data.highlightBoundary(override)
    }

    insertSaveFailed(fails){
        this.data.insertSaveFailed(fails)
    }

    insertSaveSucceeded(saves){
        this.data.insertSaveSucceeded(saves)
    }

    insertSources(sources){
        this.data.insertSources(sources)
    }

    insertTargets(targets){
        this.data.insertTargets(targets)
    }

    async promptBoundary(options={}){
        this.clearBoundary(options);
        await this.data.promptBoundary()
        if(options.highlight) this.highlightBoundary(true)
    }

    async randomBoundary(options = {}){
        await this.setBoundary(options)
    }

    randomTarget(){
        this.clearTargets()
        this.setTargets()
    }

    async setBoundary(options = {}){
        this.clearBoundary(options);
        await this.data.setBoundary()
        if(options.highlight) this.highlightBoundary(true)
    }

    setBoundaryEligibleTargets(){
        this.data.setBoundaryEligibleTargets()
    }

    setLevels(levels, fallbackLevels = []){
        this.data.setOverrideLevels(levels)
        this.data.setTargetLevels(levels, fallbackLevels)
        this.data.setLevels()
    }

    setTargets(){
        this.data.setTargets()
    }


    async updateBoundary(boundary, options={}){
        this.data.updateBoundary(boundary)
        await this.setBoundary(options)
    }

    async updateLocation(location, options={}){
        this.data.updateLocation(location);
        await this.setBoundary(options);
    }

    updateSaveFailed(saves){
        this.data.updateSaveFailed(saves)
    }

    updateSaveSucceeded(saves){
        this.data.updateSaveSucceeded(saves)
    }

    updateSources(sources){
        this.data.updateSources(sources)
    }

    updateTargets(targets){
        this.data.updateTargets(targets)
    }
    
    setZone(){
       this.data.setZone()
    }
    
    async setZoneData(asRun = true){
        await this.data.set(asRun)
        if(!this.data.valid) {
            this.inform()
            return this.state = 0
        }
        return this.report('Data');
    }

    async set(asRun = true){     
        await this.load();
        await this.ready();
        await this.setZoneData(asRun);
    }

    async wipe(){
        if(!this.previouslyExecuted){
            for(const wipeable of this.wipeables){
                await wipeable.wipe();
            }
            return this.report('Wiped')
        }
        return this.report('Wipe Skipped')
    }
}

class executable {
    constructor(part = {}, data = executorData, id, options = {}){
        this.#data = data,
        this.#options = options,
        this._id = id,
        this.#part = part
    }

    /**v13
     * boundary class
     * stores the boundary class for the target boundary
     */
    boundary

    /**v13
     * bool
     * flags the executable to cancel out of play, typically due to critical data or conditions not being met
     */
    #cancel

    /**v13
     * ExecutorData class
     * exposes the executor data
     */
    #data

    /**v13
     * bool
     * indicates whether or not the executable has been executed
     */
    #executed

    /**v13
     * holds the result of the last likelihood roll, 1-100
     */
    #likelihoodResult

    /**v13
     * object
     * holds the data from EXECUTABLEOPTIONS constant for this given part
     */
    #options

    /**v13
     * object
     * the danger data for the given danger part
     */
    #part

    /**v13
     * boundary class
     * stores the boundary class for the twin boundary
     */
    twinBoundary

    get cancel(){
        return this.#cancel
    }

    get delay(){
        return this.part.delay ? this.part.delay : 0
    }

    /**v13
     * string
     * holds the name of the document class this executable primarily interfaces with
     */
    get document(){
        return this.#options.document
    } 


    get dualBoundaries(){
        return Object.keys(this.twinBoundary).length ? [this.boundary, this.twinBoundary] : [this.boundary]
    }

    get data(){
        return this.#data
    }

    get executed(){
        return this.#executed
    }

    /**v13
     * array
     * data pertaining to the types of files used by this part
     */
    get fileTypes(){
        return this.#options.fileTypes ?? []
    }

    get part(){
        return this.#part
    }

    get has(){
        return (!Object.keys(this.part).length || this.modules.find(m => m.dependent === true && m.active === false)) ? false : true 
    }

    get hasBoundaryScope(){
        return this.scope === 'boundary' ? true : false
    }

    get hasOffset(){
        return (this.part.offset?.x?.type || this.part.offset?.y?.type) ? true : false 
    }

    /**v13
     * getter that indicates one or more targets is eligible based on save settings and save results
     */
    get hasSaveTargets(){
        return (!this.save || (this.save > 1 ? this.data.hasFails : this.data.hasSuccesses)) ? true : false
    }

    get hasSceneScope(){
        return this.scope === 'scene' ? true : false
    }

    get hasSourcing(){
        return this.source ? true : false
    }

    get hasTargeting(){
        return this.hasTokenScope
    }

    get hasTokenScope(){
        return this.scope === 'token' ? true : false
    }

    get hasTargets(){
        return this.targets.length ? true : false
    }

    get icon(){
        return this.#options.icon ?? 'fas fa-hryvnia'
    }

    /**v13
     * array
     * data pertaining to modules integrated with this part
     */
    get modules(){
        return this.#options.modules ?? []
    }

    get name(){
        return this.#options.title ?? ''
    }

    get offset(){
        return this.part.offset
    }

    get likelihood(){
        return this.part.likelihood ? this.part.likelihood : 100
    }

    get likelihoodMet(){
        return this.likelihoodResult <= this.likelihood
    }

    get likelihoodResult(){
        return this.#likelihoodResult
    }

    /**
     * generate the levels based on what this part accepts - multiple levels or single
     */
    get levels(){
        let levels

        //take in the levels metadata to determine if this outputs a single level 'S' or multiple 'Y'
        let opt = this.#options.levels

        if(!['Y', 'S'].includes(opt)) return

        levels = opt === 'S' ?  this.levelSingle : this.levelsMulti
           
        return levels
    }
    
    /**
     * the level to use when a single level is accepted
     */
    get levelSingle(){
        let levels

        switch(this.part.levels){
            //add the level created by this execution
            case 'D':
                levels = this.data.levelAdded ?? ''
                break;
            //add the target levels and the level created by this execution. For singleton, pick between the added and the single level randomly chosen.
            case 'B':
                if(this.data.levelAdded){
                    levels = helper.pickRandom([this.data.levelSingle, this.data.levelAdded]) 
                } else{
                    levels = this.data.levelSingle
                } 
                break;
            //add the zone levels. For singleton, default to the single level randomly chosen.
            case 'Z':
                levels = this.data.levelSingleZone 
                break;
            //add the target levels from this execution. For singleton, default to the single level randomly chosen. (T)
            //default has to assign something to singleton. For many, leave as all levels
            default:
                levels = this.data.levelSingle
        }    
        return levels
    }

    /**
     * the level to use when multiple levels are accepted
     */
    get levelsMulti(){
        let levels

        switch(this.part.levels){
            //add the level created by this execution
              case 'D':
                levels = this.data.levelAdded ? [this.data.levelAdded] : []
                break;
            //add the target levels from this execution. For singleton, default to the single level randomly chosen.
            case 'T':
                levels = this.data.levelsTargeted
                break;
            //add the target levels and the level created by this execution. For singleton, pick between the added and the single level randomly chosen.
            case 'B':
                if(this.data.levelAdded){
                    levels = this.data.levelsTargeted.concat(this.data.levelAdded)   
                } else{
                    levels = this.data.levelsTargeted
                } 
                break;
            //add the zone levels. For singleton, default to the single level randomly chosen.
            case 'Z':
                levels = this.data.zone.levels
                break;
            //default has to assign something to singleton. For many, leave as all levels
            default:
                levels =  []
        }    
        return levels
    }

    get report(){
        return {"danger": this.name, "data": this, "executed": this.#executed, "modules": this.modules}
    }

    get requiresSaveFail(){
        return this.save === 2 ? true : false
    }

    get requiresSaveSuccess(){
        return this.save === 1 ? true : false
    }

    get scale(){
        return this.part.scale ? this.part.scale : 1
    }

    get scope(){
        return  this.#options.scope
    }

    get source(){
        return this.part.source ? this.part.source : ''
    }

    get sourcesSelected(){
        switch(this.part.target){
            case 'A':
                return this.sources;
            case 'R':
                return this.data.sourceAreas;
            default:
                return this.data.sourcesBlended
        }
    }
    
    get save(){
        return 0
    }

    get sources(){
        return this.data.sources
    }

    get stoppable(){
        return this.stop ? true : false
    }

    get tag(){
        return this.part.tag ? this.part.tag : ''
    }

    get taggerTag(){
        return {"tags": this.tag}
    }
    
    get targets(){
        return this.zone.sourceTreatment(this.source, (this.save ? (this.save > 1 ? this.data.save.failed : this.data.save.succeeded) : this.data.targets), this.sources);
    }  

    get wipeable(){
        return this.#options.wipeable ? true : false;
    }

    get zone(){
        return this.data.zone
    }

    async initialize(){
        this.boundary = undefined
        this.setLikelihoodResult(100)
        this.#executed = false
        this.#cancel = false
        this.twinBoundary = undefined
    }


    async check(){
        await this.checkLikelihood()
        if(!this.likelihoodMet) {
            this.informLikelihood();
            this.setCanceled();
        }
    }
    
    async checkLikelihood() {
        if(this.likelihood < 100){
            const roll = await helper.rollLikelihood();
            this.setLikelihoodResult(roll.result);
        }
    }
        
    async executePre(){
        this.setExecuted();
        (this.hasBoundaryScope && !this.data.hasBoundary) ? this.setCanceled() : this.#setBoundary()
    }

    async execute(){
        return
    }
    
    async executePost(){
        return
    }

    flipContent(axis){
        if (typeof this.offset[axis].flip == "boolean") {
            return false
        }
        return ((this.offset[axis].flip === 'A' || (this.offset[axis].flip === 'N' && helper.biRandom()) || (['B','S'].includes(this.offset[axis].flip) && this.data.offset[axis].flipLocation)) ? true : false)
    }

    informLikelihood(){
        console.log(`${this.name} likelihood of ${this.likelihood} was${this.likelihoodMet ? '' : ' not'} met with a roll of ${this.likelihoodResult}`)
    }

    async go(){
        await this.play(); 
        return this.report
    }

    async play(){  
        if(!this.has) return
        if(this.executed) await this.initialize()
        await this.check()
        if(this.cancel) return
        await this.executePre()
        if(this.cancel) return
        await this.execute()
        await this.executePost()
    }

    randomize(){
        return (!this.random || helper.biRandom())
    }

    #setBoundary(){
        if(!this.hasOffset){
            this.boundary = this.data.boundary;
            this.twinBoundary = this.data.twinBoundary
        } else {
            this.boundary = dimensionBoundary.offsetBoundary(this.data.boundary, this.data.offset, this.offset, this.data.scene)
            if(this.data.danger.hasTwinBoundary) this.twinBoundary = dimensionBoundary.offsetBoundary(this.data.twinBoundary, this.data.offset, this.offset, this.data.scene)
        }
       
    }

    setCanceled(){
        this.#cancel = true
    }

    setExecuted(){
        this.#executed = true
    }

    setLikelihoodResult(result){
        this.#likelihoodResult = result;
    }

    async wipe(){
        this.zone.wipe(this.document)
    }

    async wipeType(){
        this.zone.wipe(this.document, 'T')
    }
}

class executableWithFile extends executable{
       
    constructor(...args) {
      super(...args);
      this.setFileData([
            {id: 'image', path: this.part.file ?? '', random: this.part.randomFile ?? false}
        ])
    }

    /**v13
     * object
     * holds the files used by the part
     */
    #files

    /**v13 holds data locations for the different file types involved */
    #fileData

    /**v13
     * playlist class
     * holds the playlist associated to the audio file
     */
    #playlist

    get duration(){
        return this.part.duration ?? 0
    } 

    get fileData(){
        return this.#fileData
    }

    get files(){
        return this.#files
    }

    get has(){
        return (super.has && this.fileData.find(f => f.path)) ? true : false
    }

    get hasAudio(){
        return this.files.audio ? true : false
    }

    get hasFileData(){
        return this.fileData.find(f => f.path) ? true : false
    }

    get hasImage(){
        return this.files.image ? true : false
    }

    get playlist(){
        return this.#playlist
    }

    get randomFile(){
        return this.part.randomFile ? true : false
    }

    get volume(){
        return this.part.volume ? this.part.volume : 0.5
    } 

    /** @overide */
    async initialize(){
        await super.initialize()
        this.#playlist = undefined;
        this.#files = {};
        await this.#setFiles()
    }

     /** @override */
    async executePre(){
        await super.executePre()
        if(!this.cancel) await this.#setFiles()
    }

    #getFileData(fileType){
        return this.fileData.find(f => f.id === fileType)
    }

    async load() {
        await this.#setFiles();
    }

    /** @override */
    async #setAudioFile(){
        const {random, path} = this.#getFileData('audio')
        if(!path || !random) {
            this.#files['audio'] = path
        } else {
            this.setPlaylist(path)
            this.#setFileFromPlaylist()
        }
        if(this.#files['audio']) foundry.audio.AudioHelper.preloadSound(this.#files['audio'] )
    }

    #setFileFromPlaylist(){
        if(!this.playlist) {
            this.#files['audio'] = ''
        } else {
            const index = Math.floor(Math.random() * this.playlist.sounds.size)
            let i = 0; 
            for (let key of this.playlist.sounds) {
                if (i++ == index) {
                    this.#files['audio'] = key?.path
                    break;
                }  
            }
        }
    }

    setFileData(inData){
        this.#fileData = inData
    }

    async #setFiles(){
        for(let type of this.fileTypes){
            switch(type){
                case 'audio':
                    await this.#setAudioFile()
                    break;
                case 'image':
                case 'overlay':
                    await this.#setImageFile(type)
                    break;   
            }
        }
    }

    async #setImageFile(fileType){
        const {random, path} = this.#getFileData(fileType)
        if(!path || !random) {
            this.#files[fileType] = path
        } else {
            const files = await helper.getFilesFromPattern(path);
            this.#files[fileType] = files[Math.floor(Math.random() * files.length)]
        }
        if(dangerZone.MODULES.sequencerOn && this.#files[fileType] ) Sequencer.Preloader.preloadForClients(this.#files[fileType])
      }

    setPlaylist(name){
        this.#playlist = game.playlists.getName(name);
    }
}

class executableWithAnimation extends executableWithFile {
    /**v13 
     * Object
     * holds an object that includes the promise details that can be awaited once the animation completes
     */
  /*   #animationData  */

    /**v13 
     * Sequence class
     * holds the sequence to be played
    */
    #sequence

    /**v13
     * getter for the part's animationData
     */
/*     get animationData(){
        return this.#animationData
    } */

    /**v13
     * getter for the part's animationPromise
     */
/*     get animationPromise(){
        return this.#animationData.promise
    } */

    /**v13
     * getter for the part's sequence
     */
    get sequence(){
        return this.#sequence
    }

    /** @overide */
    async initialize(){
        await super.initialize()
        this.#sequence = new Sequence();
/*         this.#animationData = {};
        this.#animationData.promise = new Promise((resolve, reject) => {
            this.#animationData.resolve = resolve;
            this.#animationData.reject = reject;
        }).catch(err => {
            console.log('Handled animation rejection:', err);
        }); */
    }

    /** @override */
    async execute(){
        await super.execute()
        await this.sequence.play()
    }

    /** @override */
  /*   async executePost(){
        await super.executePost()
        if(!this.cancel) this.resolve()
    } */

    replaceSequence(inSequence){
        this.#sequence = inSequence
    }

  /*   reject(){
        console.log(this, this.animationData)
        this.animationData.reject(new Error('Animation failed or was cancelled'))
    }

    resolve(){
        console.log(this, this.animationData)
        this.animationData.resolve()
    } */

    /** @override */
/*     setCanceled(){
        super.setCanceled()
        this.reject()
    } */

}

class activeEffect extends executable {

    /**v13
     * array
     * holds the add data that was passed to the active effect add call
     */
    #adds

    /**v13
     * array
     * holds the delete data that was passed to the active effect add call
     */
    #deletes
    
    /**v13
     * array
     * holds the update data that was passed to the active effect add call
     */
    #updates

    get add(){
        return this.data.danger.effectAddEffects
    }

    get delay(){
        return this.flag.delay ? this.flag.delay : 0
    }

    get delete(){
        return this.data.danger.effectDeleteEffects
    }

    get disable(){
        return this.data.danger.effectDisableEffects.filter(e => !this.enable.includes(e))
    }

    get enable(){
        return this.data.danger.effectEnableEffects
    }

    get toggle(){
        return this.data.danger.effectToggleEffects.filter(e => !this.enable.includes(e)).filter(e => !this.disable.includes(e))
    }

    get effect(){
        const obj = this.part
        if(obj.hasOwnProperty('label')) {
            obj.name = obj.label;
            delete obj.label;
          }
        return obj
    }

    get flag(){
        return this.hasFlag ? this.effect.flags[dangerZone.ID] : {}
    }

    //data not within flags was deprecated in v14 
    get hasDeprecatedEffect(){
        if(
            this.effect.name ||
            this.effect.icon ||
            this.effect.duration ||
            this.effect.description ||
            this.effect.img ||
            this.effect.changes
        ) {
            return true
        }
        return false
    }

    get hasFlag(){
        return this.effect.flags?.[dangerZone.ID] ? true : false
    }

    get limit(){
        return this.flag.limit ? this.flag.limit : false
    }
    
    get save(){
        return this.data.danger.save.ae ? parseInt(this.data.danger.save.ae) : 0
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#adds = []
        this.#deletes = []
        this.#updates = []
    }

    /** @override */
    async execute(){      
        await super.execute()        
        for (const token of this.targets) {
            if(!token.actor) continue
            await this.#updateEffects(token)
            await this.#deleteEffects(token)     
            await this.#addEffects(token)                
        }
    }

    async #addEffects(token){
        const tokenEffects = token.actor.effects
        const adds = []
        const uuidList = this.add.filter(
            uuid => !this.limit || !tokenEffects.find(e => e.flags[dangerZone.ID]?.uuid === uuid)
            )
                
        if(uuidList.length){
            uuidList.map(u => adds.push(
                    Object.assign(fromUuidSync(u), {flags: {[dangerZone.ID]: {uuid: u}}})
                )
            )
        }       
        if(this.hasDeprecatedEffect) {//v14 deprecated data handling
            if(!this.limit || !tokenEffects.find(e => e.flags[dangerZone.ID]?.origin === this.data.danger.id)){
                adds.push(this.effect)
            }
            
        }
        
        if(adds.length){
            const add = await token.actor.createEmbeddedDocuments("ActiveEffect", adds);
            this.#adds.push({token: token, data: add}) 
        }
    }

    async #deleteEffects(token){
        const data = this.#getData(token, this.delete, 0)
        if(data.length) await token.actor.deleteEmbeddedDocuments("ActiveEffect", data);
        this.#deletes.push({token: token, data: data})  
    }

    #getData(token, array, type){
        if(!token.actor) return []
        const effects = token.actor.effects.filter(e => array.includes(e.name))
        switch(type){  
            case 0: 
                return effects.map(e => e._id) 
            case 1:
                return effects.map(e => ({_id: e._id, disabled: false})) 
            case 2:
                return effects.map(e => ({_id: e._id, disabled: true})) 
            case 3:
                return effects.map(e => ({_id: e._id, disabled: e.disabled ? false : true})) 
        }
    }

    async #updateEffects(token){
        let data = [];
        data = data.concat(this.#getData(token, this.enable, 1))
        data = data.concat(this.#getData(token, this.disable, 2))
        data = data.concat(this.#getData(token, this.toggle, 3))
        if(data.length) await token.actor.updateEmbeddedDocuments("ActiveEffect", data);
        this.#updates.push({token: token, data: data})  
    }

}

class ambientLight extends executable{

    /**v13
     * array
     * holds the lights returned from the document create call
     */
    #lights;

    get angle(){
        return this.part.angle
    }

    get attenuation(){
        return this.part.attenuation
    }

    get bright(){
        return this.part.bright
    }

    get coloration(){
        return this.part.coloration
    }

    get contrast(){
        return this.part.contrast
    }

    get darkness(){
        return this.part.darkness
    }

    get dim(){
        return this.part.dim
    }

    get flag(){
        const flg = foundry.utils.mergeObject({}, this.data.flag)
        return flg
    }

    get hidden(){
        return this.part.hidden ?? false
    }

    get lightAnimation(){
        return this.part.lightAnimation
    }

    get lights(){
        return this.#lights
    }

    get locked(){
        return this.part.locked
    }

    get luminosity(){
        return this.part.luminosity
    }

    get negative(){
        return (this.luminosity < 0 || this.part.negative ? true : false)
    }

    get priority(){
        return this.part.priority ?? 0
    }

    get rotation(){
        return this.part.rotation
    }

    get saturation(){
        return this.part.saturation
    }

    get shadows(){
        return this.part.shadows
    }

    get tag(){
        return this.part.tag
    }

    get tintAlpha(){
        return  this.part.tintAlpha//Math.pow(this.part.tintAlpha, 2).toNearest(0.01)
    }

    get tintColor(){
        return this.part.tintColor
    }

    get vision(){
        return this.part.vision ? true : false
    }

    get walls(){
        return this.part.walls ? true : false
    }

    get has(){
        return (super.has && (this.dim || this.bright)) ? true : false
    }  

    get #lightData() {
        const light = {
            config: {
                alpha: this.tintAlpha,
                angle: this.angle,
                animation: {
                    reverse: this.lightAnimation.reverse,
                    speed: this.lightAnimation.speed,
                    intensity: this.lightAnimation.intensity,
                    type: this.lightAnimation.type
                },
                attenuation: this.attenuation ? this.attenuation : (this.part.gradual ? 0.5 : 0.0),
                bright: this.bright,
                color: this.tintColor,
                coloration: this.coloration,
                contrast: this.contrast,
                darkness: this.darkness,
                dim: this.dim,
                luminosity: this.luminosity,
                negative: this.negative,
                priority: this.priority,
                saturation: this.saturation,
                shadows: this.shadows
            },   
            elevation: this.boundary.bottomToElevation,            
            hidden: this.hidden,
            levels: this.levels,
            locked: this.locked,
            rotation: this.#flipRotation(),
            vision: this.vision,
            x: this.boundary.center.x,
            y: this.boundary.center.y,
            walls: this.walls,
            flags: this.flag
        }
        if(dangerZone.MODULES.taggerOn && this.tag) light.flags['tagger'] = this.taggerTag
        return light
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#lights = []
    }

    /** @override */
    async execute(){
        await super.execute()
        this.#lights = await this.data.scene.createEmbeddedDocuments("AmbientLight",[this.#lightData]);
        if(this.part.clear.type) this.#postEvent() 
        if(this.part.clear.type !== 'D') this.data.fillSourceAreas()
    }

    #flipRotation(){
        const xFlip = this.flipContent('x');
        const yFlip = this.flipContent('y');
        let flipAmt = 0
        if(xFlip){
            if(yFlip) {flipAmt = this.offset.x.adj + this.offset.y.adj} else {flipAmt = this.offset.x.adj}
        } else if(yFlip) {flipAmt = this.offset.y.adj}
        let ang = this.rotation + flipAmt;
        if(ang < 0){ang = 360 + ang} 
        else if (ang >= 360) {ang = 360 - ang}
        return ang
    }

    async #postEvent(){
        if(this.part.clear.delay) await helper.wait(this.part.clear.delay);
        switch(this.part.clear.type){
            case 'O':
                const updates = this.lights.filter(l => this.data.scene.lights.find(lt => lt.id === l.id)).map((data) => ({
                    _id: data.id,
                    hidden: true,
                  }));
                this.data.scene.updateEmbeddedDocuments("AmbientLight", updates);
                break;
            case 'D':
                await this.data.scene.deleteEmbeddedDocuments("AmbientLight",this.lights.filter(l => this.data.scene.lights.find(lt => lt.id === l.id)).map(l => l.id))
                break;
        }
        
    }
}   

class audio extends executableWithFile {

    constructor(...args) {
      super(...args);
      this.setFileData([{id: 'audio', path: this.part.file ?? '', random: this.part.randomFile ?? false}])
    }

    /**v13
     * Audio Helper sound class
     * stores the generated sound so that functionality can stop it or adjust it as needed.
     */
    #sound

    get fade(){
        return this.part.fade ?? 0
    }

    get preFadeDown(){
        let diff = this.duration - this.fade
        if(diff > 0){
            return diff
        } else {
            return 0
        }
    }

    get sound(){
        return this.#sound
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#sound = undefined
    }

    /** @override */
    async execute(){
        await super.execute()
        this.#sound = await foundry.audio.AudioHelper.play({src: this.files.audio, volume: this.volume, loop: false, autoplay: true}, true)
        this.#schedule();
    }

    async #fade(duration = this.fade){
        await this.sound.fade(0, {duration: duration})
    }

    async #schedule(){
        if(this.duration){
            await helper.wait(this.preFadeDown)
            if(this.fade) await this.#fade()
            await this.stop();            
        }
    }

    async stop(){
        if(this.#sound?.id){
            game.socket.emit('module.danger-zone', {stop: this.sound.id})
            dangerZone.log(false, 'Stopping sound...', this.sound)
            await this.#fade(250)
            this.sound.stop();
            dangerZone.log(false, 'Stopped sound...', this.sound)
        }  
    }

}

class combat extends executable {

    /**v13
     * combat class
     * holds combat class created by this executable
     */
    #combat

    /**v13
     * array
     * holds the token documents for use in adding or rolling initiative by this executable
     */
    #initiativeTargets

    get addSource(){
        return this.part.source.add
    }

    get addTargets(){
        return this.part.targets.add
    }
    
    get combat(){
        return this.#combat ?? game.combats.find(c => c.scene?.id === this.data.sceneId && c.active) ?? game.combats.find(c => c.isActive)
    }

    get has(){
        return (super.has && this.data.danger.hasCombat) ? true : false
    }

    get initiative(){
        return this.part.initiative.type
    }

    get initiativePlayer(){
        return this.part.initiative.player ?? false
    }

    get initiativeTargets(){
        return this.#initiativeTargets
    }

    get initiativeValue(){
        return this.part.initiative.value ?? 0
    }

    get newCombat(){
        return this.part.new ?? false
    }

    get spawn(){
        return this.part.spawn 
    }
    
    get start(){
        return this.part.start 
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#combat = undefined
        this.#initiativeTargets = []
    }

    /** @override */
    async executePre(){
        await super.executePre()
        this.#checkActiveCombat()
    }
        
    /** @override */
    async execute(){  
        await super.execute()  
        if(this.newCombat) await this.#newCombat()
        this.#setTargets()
        if(this.initiativeTargets.length) await this.#addToCombat()
        if(this.initiative === 'R') {
            await this.#rollInitiative()
        } else if(this.initiative ==='S'){
            await this.#setInitiative()
        }
        if(this.start && !this.combat.started) await this.combat.startCombat()
    }

    async #addToCombat(){
        for(const token of this.initiativeTargets){if(!this.#tokenCombatant(token)) await token.toggleCombatant(this.combat)}
    }

    #appendInitiativeTargets(targets){
        this.#initiativeTargets = this.#initiativeTargets.concat(targets.filter(s => !this.initiativeTargets.find(t => t.id === s.id)))
    }

    #checkActiveCombat(){
        if(!this.newCombat && !this.combat) {
            ui.notifications?.error(game.i18n.localize("DANGERZONE.alerts.no-active-combat"))
            this.setCanceled()
        }
    }

    async #newCombat(){
        this.#combat = await Combat.create({scene: this.data.sceneId})
        await this.#combat.activate()
    }

    #tokenCombatant(token){
        return this.combat.combatants.find(c => c.token.id === token.id) 
    }

    async #rollInitiative(){
        const rollIds = []
        for(const token of this.initiativeTargets){
            if(!this.initiativePlayer && helper.getActorOwner(token)) continue
            const combatantId = this.#tokenCombatant(token)?.id
            if(combatantId) rollIds.push(combatantId) 
        }
        if (rollIds.length) await this.combat.rollInitiative(rollIds, {updateTurn: false})
    }
    
    async #setInitiative(){
        for(const token of this.initiativeTargets){
            if(!this.initiativePlayer && helper.getActorOwner(token)) continue
            if(this.#tokenCombatant(token)?.id) await this.combat.setInitiative(this.#tokenCombatant(token).id, this.initiativeValue)
        }
    }

    #setInitiativeTargets(targets){
        this.#initiativeTargets = targets
    }

    #setTargets(){
        if(this.addTargets) this.#setInitiativeTargets(this.targets)
        if(this.addSource && this.data.hasSources) this.#appendInitiativeTargets(this.sources)
        if(dangerZone.MODULES.portalOn && this.spawn) this.#appendInitiativeTargets(this.data.spawn.tokens)
    }

}

class damageToken extends executable{

    /**v13
     * Boolean
     * Indicates that damage can be auto-applied
     */
    #apply

    /**v13
     * String
     * used in construction of the final chat message
     */
    #chatMessageResults


    /** v13
     * Array
     * Stores objects containing the data sent to the damage token method for use further on in process in generating the chat message.
     */
    #damageResults


    /** v13
     * String
     * Holds derived string for use in generating a chat message to the GM
     */
    #gmChatMessageResults

    /**v13
     * Integer
     * Holds the count of tokens damaged that are not player owned, so as to advertise quantity damaged in chat without providing additional details to non-GMs.
     */
    #gmDamageCount

    get apply(){
        return this.#apply
    }

    get chatMessageResults(){
        return this.#chatMessageResults
    }

    get damages(){
        const arr = [];
        if(this.primaryDamage.amount && this.primaryDamage.type) arr.push(this.primaryDamage)
        if(this.secondaryDamage.amount && this.secondaryDamage.type) arr.push(this.secondaryDamage)
        return arr
    }

    get damageResults(){
        return this.#damageResults
    }
    
    get damageRoll(){
        return CONFIG.Dice.DamageRoll
    }

    get enable(){
        return this.part.enable
    } 

    get flavor(){
        return this.part.flavor ? this.part.flavor.replace(/@alias/i,this.targetNames) : ''
    } 

    get flavorIsIndividual(){
        return (this.flavor.indexOf('@elevation')!==-1 || this.flavor.indexOf('@moved')!==-1) ? true : false
    }

    get gmChatMessageResults(){
        return this.#gmChatMessageResults
    }

    get gmDamageCount(){
        return this.#gmDamageCount
    }

    get has(){
        return (super.has && this.enable && this.part.amount) ? true : false
    }

    get hasSaves(){
        return (this.data.danger.save.enable && this.damages.find(d => ['N', 'H'].includes(d.save))) ? true : false
    }

    get isBulk(){
        return (this.primaryDamage.amount.indexOf('@')!==-1 || this.secondaryDamage.amount.indexOf('@')!==-1 || this.flavor.indexOf('@elevation')!==-1 || this.flavor.indexOf('@moved')!==-1) ? false : true
    }

    get primaryDamage(){
        return {
            amount: this.part.amount ?? '',
            save: this.part.save ?? '',
            type: this.part.type ?? '',
        }
    }

    get requiresSaveFail(){
        return (this.primaryDamage.save === "N" || this.secondaryDamage.save ==='N') ? false : true
    }

    get requiresSaveSuccess(){
        return (this.primaryDamage.save === "H" || this.secondaryDamage.save ==='H') ? true : false
    }

    get secondaryDamage(){
        return {
            amount: this.part.secondary?.amount ?? '',
            save: this.part.secondary?.save ?? '',
            type: this.part.secondary?.type ?? ''
        }
    } 
    
    get targets(){
        return this.data.zone.sourceTreatment(this.source, this.data.targets, this.sources);
    }

    get targetNames(){
        return helper.joinWithAnd(this.targets.map(t => t.name))
    }
    
    get type(){
        return this.part.type
    } 
    
    /** @override */
    async initialize(){
        await super.initialize()
        this.#apply = game.settings.get('danger-zone', 'apply-damage') ?? false,
        this.#chatMessageResults = ''
        this.#gmChatMessageResults = ''
        this.#gmDamageCount = 0
        this.#damageResults = []
    }

    /** @override */
    async execute(){    
        await super.execute()
        this.isBulk ? await this.#bulkWorkflow() : await this.#individualWorkflow()
        if(this.damageResults.length) this.#messageDamage()
    }

    async #applyDamage(options){
        if(!options.targets.length) return
        
        const damages = dnd5e.dice.aggregateDamageRolls(options.damageRolls, {respectProperties: true}).map(roll => ({
            value: roll.total,
            type: roll.options.type
        }));

        const message = await ChatMessage.create(
            {flavor: options.flavor, mode: "ooc", rolls: options.damageRolls, emote:false, flags: {
                dnd5e: { targets: options.targets.map(target => ({
                    name: target.name,
                    img: target.texture.src,
                    uuid: target.actor.uuid,
                    ac: target.actor.system.attributes.ac.value
             }))
            }
            }
        })

        for(const token of options.targets){
            if(this.apply) await token.actor.applyDamage(damages, {multiplier: 1, invertHealing: true, ignore: false}); 
            this.#damageResults.push({token: token, flavor: options.flavor, name: token.name, damages: damages} )    
        }
    }

    async #bulkWorkflow(){
        let success = [], remainder = [];
        if(this.data.hasSuccesses && this.hasSaves){
            success = this.data.save.succeeded
            remainder = this.data.save.failed
        } else {
            remainder = this.targets
        }

        const damageRolls = [], successDamageRolls = []
        for (const damage of this.damages){
            if(remainder.length){
                const damageRoll = await new this.damageRoll(damage.amount, {}, {type: damage.type}).evaluate();     
                damageRolls.push(damageRoll)
            }
            if(success.length){
                const successDamageRoll =  damage.save ==='N' ? await new this.damageRoll('0', {}, {type: damage.type}).evaluate() : await new this.damageRoll(`floor((${damage.amount})/2)`, {}, {type: damage.type}).evaluate();     
                successDamageRolls.push(successDamageRoll)
            }
        }

        if(remainder.length) await this.#applyDamage({targets:remainder, damageRolls: damageRolls, flavor: this.flavor})
        if(success.length) await this.#applyDamage({targets:success, damageRolls: successDamageRolls, flavor: this.flavor})
    }

    async #individualWorkflow(){
        for (const token of this.targets){
            const damageRolls = []
            //handle movement and elevation paramters
            const mvMods = this.data.tokenMovement.find(t => t.tokenId === token.id);
            const e = mvMods?.e ? mvMods.e : 0; const mv = Math.max((mvMods?.hz ? mvMods.hz : 0), (mvMods?.v ? mvMods.v : 0));
            
            for (const damage of this.damages){
                if(this.hasSaves && damage.save ==='N' && this.data.save.succeeded.find(t => t.id === token.id)) {
                    damageRolls.push(await new this.damageRoll('0', {}, {type: damage.type}).evaluate())
                    continue;
                }
               
                let dice = damage.amount.replace(/@elevation/i,e).replace(/@moved/i,mv);

                //apply half damage
                if(this.hasSaves && damage.save === 'H' && this.data.save.succeeded.find(t => t.id === token.id)) dice = `floor((${dice})/2)`
                const damageRoll = await new this.damageRoll(dice, {}, {type: damage.type}).evaluate();     
                damageRolls.push(damageRoll)
            }
            await this.#applyDamage({targets:[token], damageRolls: damageRolls, flavor: this.flavor.replace(/@elevation/i,e).replace(/@moved/i,mv)})
        }
    }

    async #messageDamage(){
        for(const damage of this.damageResults){
            let text = '', 
                hasSecondary = damage.damages.length > 1 ? true : false, 
                primary= damage.damages[0], 
                secondary = damage.damages[1], 
                primSaveMessage = '',
                secSaveMessage = '';
            const flavor = (this.flavorIsIndividual && damage.flavor) ? damage.flavor + '. ' : ''

            if(this.hasSaves){
                primSaveMessage += this.#saveResult(this.primaryDamage, damage)
                secSaveMessage += this.#saveResult(this.secondaryDamage, damage)
            }

            text += `<div>${flavor}${damage.name} damaged for `

            if(hasSecondary){
                text += `<span class="danger-zone-label">${primary.value}</span> ${primary.type}${primSaveMessage} and <span class="danger-zone-label">${secondary.value}</span> ${secondary.type}${secSaveMessage}`
            } else {
                text += `<span class="danger-zone-label">${primary.value}</span> ${primary.type}${primSaveMessage}`
            }
            text += `.<br><hr></div>`
            if(helper.getActorOwner(damage.token)) {
                this.#chatMessageResults += text
            } else {
                this.#gmDamageCount = ++this.#gmDamageCount
                this.#gmChatMessageResults += text
            } 
        }

        if(this.chatMessageResults || this.gmDamageCount){
        ChatMessage.create({
            content: `<div class="danger-zone-chat-message-title">${(this.flavorIsIndividual || !this.flavor) ?  'Damage Results' : this.flavor}</div><div class="danger-zone-chat-message-body">${this.chatMessageResults}` + (this.gmDamageCount ? `<div>GM applied damage to ${this.gmDamageCount} other tokens.</div>` : '') + '</div>'
            })
        }

        if(this.gmChatMessageResults){
            ChatMessage.create({
                content: `<div class="danger-zone-chat-message-title"><i class="fas fa-radiation"></i> GM Applied Damage</div><div class="danger-zone-chat-message-body">${this.gmChatMessageResults}</div>`,
                whisper: ChatMessage.getWhisperRecipients("GM") 
            })
        }
    }

    #saveResult(damageData, damageResults){
        if(this.data.save.succeeded.find(t => t.id === damageResults.token.id)){
            switch(damageData.save){
                case 'F': 
                    return ' (full damage on save)'
                case 'H': 
                    return ' (half damage on save)'
                default:
                    return ' (no damage on save)' 
            }
        } else {
            return ' (failed save)'
        }
    }
}

class flavor extends executable{

    get delay(){
        return -1
    }

    get flavor(){
        return this.part
    }
    
    get has(){
        return (this.flavor && !this.data.previouslyExecuted) ? true : false
    }

    /** @override */
    async execute(){
        await super.execute()
        await ChatMessage.create({content : `<div class="danger-zone-chat-message-body-black">${this.flavor}</div>`})
    }
}

class Canvas extends executable{
    
    get duration(){
        return !this.part.effect.duration ? 1 : this.part.effect.duration
    }

    get has(){
        return (super.has && (this.type || this.pan.active)) ? true : false
    }

    get intensity(){
        return !this.part.effect.intensity ? 1 : this.part.effect.intensity
    }

    get iteration(){
        return !this.part.effect.iteration ? 1 : this.part.effect.iteration 
    }

    get pan(){
        return this.part.pan ?? {}
    }
    
    get type(){
        return this.part.effect.type
    }

    /** @override */
    async execute(){
        await super.execute()
        if(dangerZone.MODULES.sequencerOn && (this.type === 'shake' || this.pan.active)){
            let s = new Sequence().canvasPan()
            if(this.pan.active){
                s = s.atLocation(this.boundary.center)
                    if(this.pan.speed) s = s.speed(this.pan.speed) 
                    if(this.pan.scale) s = s.scale(this.pan.scale)
                    if(this.pan.lock) s = s.lockView(this.pan.lock) 
            }
            if(this.type ==='shake')
                s = s.shake({
                            duration: this.duration,
                            strength: this.intensity,
                            frequency: this.iteration
                        })
            return s.play()
        }
    }
}

class item extends executable {

    /**v13
     * compendium document
     * holds the compendium for this part
     */
    #compendium;

    /**v13
     * array
     * the items that are selected from the compendium for use by this executable
     */
    #items

    get action(){
        return this.part.action ? this.part.action : ''
    }

    get compendium(){
        return this.#compendium
    }

    get compendiumName(){
        return this.part.compendiumName ? this.part.compendiumName : ''
    }

    get has(){
        return (!this.itemNames.length || !super.has) ? false : true 
    }

    get hasUpdates(){
        return this.part.updates ? true : false
    }

    get items(){
        return this.#items
    }

    get pile(){
        return this.part.pile ? true : false
    } 

    get itemNames(){
        return this.part.name
    }

    get source(){
        return this.part.source
    } 

    get save(){
        return this.data.danger.save.it ? parseInt(this.data.danger.save.it) : super.save
    }

    /** @override */   
    async initialize(){
        await super.initialize()
        this.#items = []
    }

    /** @override */
    async execute(){    
        if(!['D','E'].includes(this.action)){
            if(this.compendiumName) await this.#getCompendium() 
            this.#getItems()
            if(!this.items.length) return 
        }
        if(this.pile && dangerZone.MODULES.itemPileOn) {
            const pilePos = canvas.grid.getTopLeftPoint({x:this.boundary.center.x, y:this.boundary.center.y})
            await ItemPiles.API.createItemPile({
                position: {x: pilePos.x, y: pilePos.y}, 
                sceneId: this.data.scene.id, 
                items: this.items, 
                pileActorName: false,
                tokenOverrides: {levels: this.levels}
                }
            )
            return
        }
        for (const token of this.targets) { 
            if(!token.actor) continue
            let crtdItms = []
            if(this.action === 'A'){
                crtdItms = await token.actor.createEmbeddedDocuments('Item', this.items)
                if(this.hasUpdates) await this.#updateTokenItem(token, crtdItms)
            } else if(this.action === 'B'){
                const notOn = this.items.filter(t => !token.actor.items.find(i=> i.name === t.name))
                if(!notOn.length) return
                crtdItms = await token.actor.createEmbeddedDocuments('Item', notOn)
                if(this.hasUpdates) await this.#updateTokenItem(token, crtdItms)
            } else if(this.action === 'D' || this.action === 'E'){
                let del = []
                if(this.action === 'E') {
                    del = token.actor.items.filter(i => this.itemNames.includes(i.name))
                 } else{
                    for(const item of this.itemNames){
                        let j = token.actor.items.find(i => i.name === item)
                        if(j) del.push(j)
                    }
                 }
                if(del.length) await token.actor.deleteEmbeddedDocuments('Item', del.map(i => i.id))
            } else {
                const itms = token.actor.items.filter(i => this.itemNames.includes(i.name))
                if(itms.length) await this.#updateTokenItem(token, itms)
            }
        }
    }

    async #getCompendium(){
        this.#compendium = await game.packs.find(p=>p.collection === this.compendiumName)?.getDocuments();
        if(!this.compendium) dangerZone.log(false, 'Compendium Not Found ', this)
    }

    #getItems(){
        for(const item of this.itemNames){
            let found;
            if(this.compendium) found = this.compendium.find(i => i.name === item)
            if(!found) found = game.items.getName(item)
            found ? this.#items.push(found) : console.log(`Item ${item} not found ${this.compendium ? 'in provided compendium.' : 'in world.'}`) 
        }
    }

    #updates(item){
        const updates = this.part.updates ? helper.stringToObj(this.part.updates, {document:item}) : {}
        const update = updates[item.name]
        if(update && this.tag) update['flags'] = {"tagger": this.taggerTag}
        return update
    }

    async #updateTokenItem(token, arr){
        const toUpdate = arr.map(i => ({_id: i.id, ...this.#updates(i)})).filter(i => Object.keys(i).length > 1)
        await token.actor.updateEmbeddedDocuments('Item', toUpdate);
    }
}

class lastingEffect extends executableWithFile{

    /**v13
     * array
     * Holds tile data that will be used later in the execution during the create document call
    */
    #tiles

    get alpha(){
        return this.part.alpha
    }

    get autoplay(){
        return this.part.autoplay === false ? false : true
    }

    get hidden(){
        return this.part.hidden
    }

    /**@override */
    /*get levels(){
        return this.boundary.levels
    }
*/
    get locked(){
        return this.part.locked ?? false
    }

    get loop(){
        return this.part.loop
    }

    get occlusion(){
        return this.part.occlusion
    }

    get restrictions(){
        return {
            light: this.part.roof ? this.part.roof : this.part.restrictions.light,
            weather: this.part.roof ? this.part.roof : this.part.restrictions.weather
        }
    }

    get rotation(){
        return this.part.rotation ?? 0
    }

    get save(){
        return this.data.danger.save.le ? parseInt(this.data.danger.save.le) : super.save
    }

    get scaleY(){
        return this.part.scaleY !== undefined ? this.part.scaleY : this.scale
    }

    get tiles(){
        return this.#tiles
    }

    get tint(){
        return this.part.tint ?? ''
    }

    get volumne(){
        return this.part.volume ?? 0
    }

    get z(){
        return this.part.z
    }

    async initialize(){
        await super.initialize()
        this.#tiles = []
    }

    /** @override */
    async execute(){
        await super.execute()
        if(this.hasSaveTargets){
            this.#build();
            await this.data.scene.createEmbeddedDocuments("Tile", this.tiles);
        }
        this.data.fillSourceAreas()
    }

    #build(){
        this.#tiles.push(this.#getData())
    }

    #getData(){
        const tile = {
            alpha: this.alpha,
            elevation: this.boundary.bottomToElevation, //set to bottom of elevation, like ambient lights
            flags: this.data.flag,
            hidden: this.hidden,
            locked: this.locked,
            height: this.boundary.height,
            levels: this.levels,
            occlusion: {
                alpha: this.occlusion.alpha,
                mode: CONST.TILE_OCCLUSION_MODES[this.occlusion.mode] 
            },
            restrictions: this.restrictions,
            sort: this.z,
            texture: {
                anchorX: 0,
                anchorY: 0,
                rotation: this.rotation,
                src: this.files.image,
                scaleX: this.flipContent('x') ? this.scale * -1 : this.scale,
                scaleY: this.flipContent('y') ? this.scaleY * -1 : this.scaleY,
                tint: this.tint
            },
            width: this.boundary.width,
            video: {autoplay: this.autoplay, loop: this.loop, volume: this.volume},
            x: this.boundary.A.x,
            y: this.boundary.A.y
        };
        if(dangerZone.MODULES.taggerOn && this.tag) tile.flags['tagger'] = this.taggerTag
        
        return tile
    } 
}

class level extends executable {

    //holds the level class that is built
    #level

    //name of the level
    #name

    //update obj used in update to other levels on scene
    #otherLevelsUpdate = []

    get background(){
        return this.part.background
    }

    /**@override */
    /**
     * Within plan, this comes after save (-2) and before all else, so the dimensions are available for use
     */
    get delay(){
        return -1
    }

    get elevationSource(){
        return this.part.elevation ?? 'T'
    }

    /**Elevation is set either to zone or target elevation
        Z: Zone
        T: Target
     */
    get elevation(){
        let elevation
        if(this.elevationSource === 'Z'){ //zone elevation
            elevation = {bottom: this.zone.scene.elevation.bottom, top: this.zone.scene.elevation.top, base: 0}
        } else { //target elevation
            elevation = {bottom: this.boundary.bottom, top: this.boundary.top, base: 0}
        }
        return elevation
    }

    get flag(){
        const flg = foundry.utils.mergeObject({}, this.data.flag)
        return flg
    }

    get fog(){
        return this.part.fog
    }

    get foreground(){
        return this.part.foreground
    }
    
    get has(){
        //don't trigger if executable has not met or this is not enabled
        if (!super.has || !this.data.danger.hasLevel) return false

        return true
    }

    get levelId(){
        return this.#level?.[0]?.id ?? ''
    }

    /**
     * Levels this level is visible from
     */
    get levelsVisibleFrom(){
         return this._levelsFromParameter(this.part.visibility.to)
    }

    /**
     * return the name
     */
    get name(){
        return this.#name
    }

    get textures(){
        return this.part.textures
    }
    
    get updateData(){
        return [{
            background: this.background,
            elevation: this.elevation,
            fog: this.fog,
            flags: this.flag,
            foreground: this.foreground,
            name: this.name,
            textures: this.textures,
            visibility: {levels: this.visibleLevels}
        }]
    }

    /**
     * Levels visible to this level
     */
    get visibleLevels(){
        return this._levelsFromParameter(this.part.visibility.from)
    }

    /** @override */
    async execute(){
        await super.execute()
        await this.#build();
        this.data.setLevelAdded(this.levelId)
    }

    async #build(){

        //don't trigger if set to only add if name doesn't already exits
        if(this.part.add === 'X' && this._nameExists()) {
            this.#level = this.data.scene.levels.filter(l => l.name === this.part.name)
            return 
        }

        //set a unique name
        this._setName()

        //create the level
        this.#level = await this.data.scene.createEmbeddedDocuments("Level", this.updateData);

        //update the other levels on the scene to see this level, as applicable
        if(this.levelsVisibleFrom.length) await this.#updateOtherLevels()
    }

    //
    async #updateOtherLevels(){

        //iterate through each level id in the array and 
        for(const id of this.levelsVisibleFrom){
            let level = this.data.scene.levels.get(id)
            if(level){
                const arr = [...level.visibility.levels.add(this.levelId)]
                const updateObj = {
                    _id: id, 
                    visibility: {levels: arr}
                }
                this.#otherLevelsUpdate.push(updateObj);
            }
        }
        await this.data.scene.updateEmbeddedDocuments("Level", this.#otherLevelsUpdate)
    }

    /**
     * 
     * @param {string} inParameter //code from constant that represents a set of levels to return
     * @returns 
     */
    _levelsFromParameter(inParameter){
        let levels
        const sceneLevels = helper.filterLevels(this.data.scene, {output: 'ids'})
        switch(inParameter){
            case 'S':
                levels = sceneLevels
                break;
            case 'Z':
                levels = this.data.zone.levels.length ? this.data.zone.levels : sceneLevels
                break;
            case 'T':
                levels = this.data.levelsTargeted.length ? this.data.levelsTargeted : sceneLevels
                break;
            default:
                levels = []
        }
        return levels
    }

    _nameExists(){
        return this.data.sceneLevelNames.includes(this.part.name) ? true : false
    }

    _setName(){
        let name
        if(!this._nameExists()) {
            name = this.part.name
        } else {
            name =  helper.nameIterator(this.part.name, new Set(this.data.sceneLevelNames))
        }
        this.#name = name
    }
}

class macro extends executable{
    
    get has(){
        return this.macroId ? true : false
    }

    get macro(){
        return this.macroId ? fromUuidSync(this.macroId) : false
    }

    get macroId(){
        return this.part.uuid
    }

    /** @override */
    async execute(){
        await super.execute()
        if(this.macro) await this.macro.execute({args: [this.data?.parent?.parent], data: this.data, workflow: this.data?.parent?.parent, executor: this.data?.parent});
    }
}

class mutate extends executable {

    /**v13
     * array
     * Holds the updates to pass into the actor document update method
     */
    #actorUpdates

    /**v13
     * array
     * Holds the updates to pass into the token document update method
     */
    #tokenUpdates

    get actorUpdates(){
        return this.#actorUpdates
    }

    get embedded(){
        return this.hasEmbedded ? helper.stringToObj(this.part.embedded) : {}
    }

    get hasActor(){
        return this.part.actor ? true : false
    }

    //get hasEmbedded(){
    //    return this.part.embedded ? true : false
    //}

    get hasToken(){
        return this.part.token ? true : false
    }

    get options(){
        return this.permanent ? {permanent: this.permanent} : {}
    }
    
    get permanent(){
        return this.part.permanent
    } 

    get save(){
        return this.data.danger.save.mt ? parseInt(this.data.danger.save.mt) : super.save
    }

    get targets(){
        return this.data.spawn.mutate ? this.data.sceneTokens.filter(t => this.data.spawn.tokens.find(s => s.id === t.id)) : super.targets
    }

    get tokenUpdates(){
        return this.#tokenUpdates
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#tokenUpdates = []
        this.#actorUpdates = []
    }

    /** @override */
    async executePre(){
        await super.executePre()  
        if(!this.permanent) this.setCanceled()
    }

    /** @override */
    async execute(){    
        await super.execute()         
        for (const token of this.targets) { 
            if(!token.actorLink) await this.#mutateActor(token);
        }
        await this.#mutateToken()
        this.data.fillSources()
    }

    #appendTokenUpdateData(token){
        const tok = helper.stringToObj(this.part.token, {document: token})
        if(this.tag) tok['flags'] = {"tagger":this.taggerTag}
        tok['_id'] = token.id
        this.#tokenUpdates.push(tok)
    }

    #getActorUpdateData(token){
        const actor = helper.stringToObj(this.part.actor, {document: token.actor})
        actor['_id'] = token.actorId
        this.#actorUpdates.push(actor)
        return actor
    }

    async #mutateActor(token){
        const obj = token.toJSON()
        if(this.hasToken) this.#appendTokenUpdateData(token)
        if(this.hasActor && token.actor) {
            const actorUpdate = this.#getActorUpdateData(token)
            await token.updateEmbeddedDocuments("Actor", [actorUpdate])
        }
        //if(this.hasEmbedded) Object.assign(obj.delta, {delta: this.embedded}) //removed for v12 with loss of Warpgate
        return obj
    }

    async #mutateToken(){
        await this.data.scene.updateEmbeddedDocuments("Token", this.tokenUpdates)
    }
}

class primaryEffect extends executableWithAnimation {

    /**v13
     * Array
     */
    #partSources

    get hasSourcing(){
        return this.source.enabled ? true : false
    }

    get repeat(){
        return this.part.repeat
    }

    get hasSources(){
        return (this.source.enabled && (this.source.name || this.sourcesSelected.length))
    }
    
    get hasSourceToTarget(){
        return this.source.enabled
    }

    get hasTargeting(){
        return (super.hasTargeting || this.hasSourceToTarget) ? true : false
    }

    get partSources(){
        return this.#partSources
    }

    get save(){
        return this.data.danger.save.fe ? parseInt(this.data.danger.save.fe) : super.save
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#partSources = []
    }

    /** @overload */
    async executePre(){
        await super.executePre()
        if(this.hasSaveTargets){
            this.#build();
        } else {
            this.setCanceled()
        }
    }

    #build(){
        const boundaries = this.data.twinDanger ? this.data.dualBoundaries : [this.boundary]
        for (const bound of boundaries){
            if(this.hasSources || this.hasSourcing){
                if(this.source.name) {
                    const taggerEntities = helper.getTagEntities(this.source.name, this.data.scene)
                    this.#partSources = helper.limitArray(helper.shuffleArray(taggerEntities),this.data.sourceLimit)
                 } else {
                    this.#partSources = this.sourcesSelected
                 } 
                if(this.partSources.length){
                    for(const document of this.partSources){
                        const source = dimensionBoundary.documentBoundary(document, this.data.scene, {retain:true});
                        if(source.A.x === bound.A.x && source.A.y === bound.A.y && source.B.x === bound.B.x && source.B.y === bound.B.y){continue}
                        this.source.swap ? this.#buildSequence(source, bound) : this.#buildSequence(bound, source);
                    }
                } else {
                    this.setCanceled()
                }
            } else {
               this.#buildSequence(bound);
            }
        }
    }

    #buildSequence(boundary, source = {}){
        this.replaceSequence(
            this.sequence.effect()
                .file(this.files.image)
                .zIndex(boundary.topToElevation)
                .elevation([boundary.bottom, boundary.top])
                .mirrorX(this.flipContent('x'))
                .mirrorY(this.flipContent('y'))
                .name(`${this.data.id}primaryEffect`)
        )
        if(source.center){
            this.replaceSequence(
                this.sequence.atLocation(source.center)
                    .stretchTo(boundary.center)
                    .template({gridSize: this.scale * 200, startPoint: this.scale * 200, endPoint: this.scale * 200})
            )
            if(this.duration) this.replaceSequence(this.sequence.waitUntilFinished(this.duration))
        } else {
            this.replaceSequence(
                this.sequence.atLocation(boundary.center)
                    .scale(this.scale)
            )    
            if(this.duration) this.replaceSequence(this.sequence.duration(this.duration))
        }
        if(this.repeat) this.replaceSequence(this.sequence.repeats(this.repeat))
    }


}

class region extends executable{

    /**v13
     * array
     * holds the dimensions to create as regions
     */
    #boundaries  

    /**v13
     * array
     * holds the region documents that were created, so that behaviors can then be added
     */
    #regions

    /**v13
     * array
     * holds the final region data to send to the document create
     */
    #regionUpdates

    get attachedToken(){
        return this.part.attachedToken ?? ""
    }

    get attachedTokenArray(){
        const arr = []

        //attach to source tokens
        if(this.attachedToken === 'S'){
            arr.push(...this.sources) 
        } 
        //attach to tokens
        else if(this.attachedToken === 'T') {
            arr.push(...this.targets) 
        }

        return arr
    }

    get boundaries(){
        return this.#boundaries
    }

    get color(){
        return this.part.color ?? ''
    }

    get displayMeasurements(){
        return this.part.displayMeasurements ?? false
    }

    get has(){
        return (super.has && this.data.danger.hasRegion) ? true : false
    }

    get highlightMode(){
        return this.part.highlightMode ?? 'shapes'
    }

    get hole(){
        return this.part.hole ?? false
    }

    /**Override
     * if wall restriction is enabled then only a single level can be returned, though field expects array
     */
    get levels(){
        return this.restriction.enabled ? [this.levelSingle] : super.levels    
    }

    get macro(){
        if(this.part.behavior.macro?.uuid && this.part.behavior.macro?.events?.length){
            return this.part.behavior.macro
        }
        return false
    }

    get pause(){
        return this.part.behavior.pause?.enable ? this.part.behavior.pause : false
    }

    get regionName(){
        return this.part.name.length ? this.part.name  : this.data.danger.name
    }

    get regionUpdates(){
        return this.#regionUpdates
    }

    get regions(){
        return this.#regions
    }

    get restriction(){
        const obj = {
              enabled: this.part.restriction?.enabled ?? false,
              type: this.part.restriction?.type ?? 'move',
              priority: this.part.restriction?.priority ?? 0
            }
        return obj
    }

    get scale(){
        return this.part.scale ?? 1
    }

    get script(){
        return this.part.behavior.script?.source ? this.part.behavior.script : false
    }

    get suppressWeather(){
        return this.part.behavior.suppressWeather?.enable ? this.part.behavior.suppressWeather : false
    }

    get teleport(){
        return this.part.behavior.teleport.enable ? this.part.behavior.teleport : false
    }

    get type(){
        let type = this.part.type ?? 'rectangle'

        //if the boundary is not equal width and height, convert to an ellipse
        if(type === 'circle' && this.boundary.width !== this.boundary.height){
            type = 'ellipse'
        }

        return type
    }

    get visibility(){
        let v
        if(this.part.visibility) v = CONST.REGION_VISIBILITY[this.part.visibility] 
        return v ?? 0
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#boundaries = []
        this.#regionUpdates = []
        this.#regions = []
    }

    /** @override */
    async execute(){
        await super.execute()
        if(this.hasSaveTargets){
            this.#build();
            this.#regions = await this.data.scene.createEmbeddedDocuments("Region", this.regionUpdates);
            await this.#addBehaviors()
        }
        this.data.fillSourceAreas()
    }

    async #addBehaviors(){
        for(let i = 0; i < this.regions.length; i++){
            let data = this.#buildBehaviors(this.regions[i])
            if (data.length) await this.regions[i].createEmbeddedDocuments("RegionBehavior", data)
        }
    }

    #build(){
        this.#boundaries = this.data.twinDanger ? this.dualBoundaries : [this.boundary]
        const tokenDuplicationCount = this.attachedTokenArray.length 

        //for each boundary, of which there are 2 when twinned
        for(let i = 0; i < this.boundaries.length; i++){
            
            const baseObj = this.#getRegionData(this.boundaries[i], i)

            //if not attaching to token, then insert the object ready for update
            if(!tokenDuplicationCount) {
                this.#regionUpdates.push(baseObj);
                continue
            } 

            //for each token being attached to. If there is no token attachment, the array will have ''
            //must have at least 1 iteration
            for(let j = 0; j < tokenDuplicationCount; j++){

                const token = this.attachedTokenArray[j]

                const obj = structuredClone(baseObj);

                //set the region to attach to token and update the name to the token name plus the existing name
                if(token){
                    obj['attachment'] = {token: token.id} 
                    obj['levels'] = [token.level] //level of region must match token level
                    if(tokenDuplicationCount > 1) obj['name'] = `${obj.name} ${token.name}`;
                }

                this.#regionUpdates.push(obj)
            }
        }
    }

    #buildBehaviors(region){
        const behaviors = []
        const isTwin = region.flags?.[dangerZone.ID]?.[dangerZone.FLAGS.SCENETILE]?.istwin
        if(this.teleport && (!isTwin || this.teleport.twin)) behaviors.push(this.#buildTeleport(region))
        if(isTwin) return behaviors
        if(this.macro) behaviors.push(this.#buildMacro())
        if(this.pause) behaviors.push(this.#buildPauseGame())
        if(this.script) behaviors.push(this.#buildScript())
        if(this.suppressWeather) behaviors.push(this.#buildSuppressWeather())
        return behaviors
    }

    #buildMacro(){
        return {
            disabled: false,
            flags: this.data.flag,
            name: `${this.regionName} Macro`,
            system: {
                events: this.macro.events,
                everyone: this.macro.everyone,
                uuid: this.macro.uuid
            },
            type: "executeMacro"
        } 
    }
    
    #buildPauseGame(){
        return {
            disabled: false,
            flags: this.data.flag,
            name: `${this.regionName} Pause Game`,
            system: {
                once: this.pause.once
            },
            type: "pauseGame"
        } 
    }

    #buildScript(){
        return {
            disabled: false,
            flags: this.data.flag,
            name: `${this.regionName} Script`,
            system: {
                events: this.script.events,
                source: this.script.source
            },
            type: "executeScript"
        } 
    }

    #buildShape(boundary){
        const obj = {
            type: this.type,
            hole: this.hole,
            rotation: 0
        }
        let dim

        const width = (boundary.width * this.scale);
        const height = (boundary.height * this.scale);

        //dimensions differ based on shape
        if(this.type ==='rectangle'){
           dim = {
                    x: boundary.A.x,
                    y: boundary.A.y,
                    width: width, 
                    height: height
                }
        } else if (this.type ==='ellipse'){
           dim = {
                x: boundary.center.x, 
                y: boundary.center.y, 
                radiusX: width/2, 
                radiusY: height/2
            }
        } else {
           dim = {
                x: boundary.center.x, 
                y: boundary.center.y, 
                radius: width/2
            }
        }

        return Object.assign(obj, dim)
    }

    #buildSuppressWeather(){
        return {
            disabled: false,
            flags: this.data.flag,
            name: `${this.regionName} Suppress Weather`,
            type: "suppressWeather"
        } 
    }

    #buildTeleport(region){
        return {
            disabled: false,
            flags: this.data.flag,
            name: this.teleport.name ?? `${this.regionName} Teleport`,
            system: {
                choice: this.teleport.choice,
                destination: this.regions.find(r => r.id !== region.id)?.uuid
            },
            type: "teleportToken"
        } 
    }

    #getRegionData(boundary, index){

        let shape = this.#buildShape(boundary);

        const rg = {
            color: this.color,
            displayMeasurements: this.displayMeasurements,
            elevation: {bottom: boundary.bottom, top: boundary.top}, 
            flags: this.data.flag,
            highlightMode: this.highlightMode,
            levels: this.levels,
            name: this.regionName,
            restriction: this.restriction,
            shapes: [shape],
            visibility: this.visibility
        };

        if(dangerZone.MODULES.taggerOn && this.tag) rg.flags['tagger'] = this.taggerTag

        if(index) {
            rg.flags[dangerZone.ID][dangerZone.FLAGS.SCENETILE].istwin = true
        } else {
            this.data.regionData.shapes.push(shape)
        }

        return rg
    } 
}

class rolltable extends executable {

    /**v13
     * Roll class
     * holds the roll result from the rolltable
     */
    #rolledResult

    /**v13 
     * RollTable document
     * holds the rolltable that this executor rolls
    */
    #table

    get rolledResult(){
        return this.#rolledResult
    }

    get table(){
        return this.#table
    }


    get options(){
        return {
            rollMode: this.whisper ? 'gmroll' : 'publicroll' 
        }
    }

    get has(){
        return (super.has && this.rolltable) ? true : false
    }

    get message(){
        return this.rolledResult?.results[0]?.description ?? ''
    }

    get rolltable(){
        return this.part.name
    }

    get whisper(){
        return this.part.whisper
    }
    
    /** @override */
    async initialize(){
        await super.initialize()
        this.#rolledResult = undefined
        this.#table = undefined
    }

    /** @override */
    async execute(){
        await this.#build()
        await this.rollMessage()
    }

    async #build(){
        this.#table = game.tables.getName(this.rolltable)
        if(!this.table) dangerZone.log(false, 'No Rolltable Found ', {rollTable: this})
    }

    async rollMessage(){
        if(this.table) {
            if(!this.table.replacement && !this.table.results?.find(r => !r.drawn)) return console.log(`Rollable table ${this.rolltable} has all results drawn.`)
            this.#rolledResult = await this.table.draw(this.options)
            Hooks.call("updateRollTable", this.rolledResult)
        }
    }
}

class save extends executable{
   
    #chatMessageResults
    
    #gmChatMessageResults
    
    #gmRollCount
    
    #saving
    
    #saveResults
    
    #playerPrompted

    get chatMessageResults(){
        return this.#chatMessageResults
    }

    get delay(){
        return -2
    }

    get diff(){
        return this.part.diff
    }

    get enable(){
        return this.part.enable
    }

    get failed(){
        return this.data.save.failed
    }

    get gmChatMessageResults(){
        return this.#gmChatMessageResults
    }

    get gmRollCount(){
        return this.#gmRollCount
    }

    get has(){
        return (super.has && this.enable) ? true : false
    }

    get playerPrompted(){
        return this.#playerPrompted
    }

    get saveResults(){
        return this.#saveResults
    }

    get saving(){
        return this.#saving   
    }

    get timeAlloted(){
        return game.settings.get('danger-zone', 'saving-throw-delay') * 1000
    }

    get type(){
        return this.part.type
    }

    get succeeded(){
        return this.data.save.succeeded
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.data["save"] = {failed: [], succeeded: []}
        this.#chatMessageResults = ''
        this.#gmChatMessageResults = ''
        this.#gmRollCount = 0
        this.#saving = []
        this.#saveResults = []
        this.#playerPrompted = []
    }

    /** @override */
    async execute(){
        await super.execute()
        await this.#applySave()
        this.#messageSave()
    }

    async #applySave(){
        let gmSaveCount = 0
        for(const token of this.targets){ 
            if(token.actor) this.#saving.push(this.#rollAbilitySave(token))  
        } 
        if(this.playerPrompted.length){
            ChatMessage.create({
                content: `<div class="danger-zone-chat-message-title"><i class="fas fa-radiation"></i> Danger Zone Saving Throw Prompted</div><div class="danger-zone-chat-message-body">${helper.joinWithAnd(this.playerPrompted)} ${this.playerPrompted.length > 1 ? 'have' : 'has'} been prompted to make a DC${this.diff} ${game.dnd5e.config.abilities[this.type]} saving throw.</div><div class="danger-zone-chat-message-footer">They have ${this.timeAlloted} seconds to respond.</div>`,
                whisper: ChatMessage.getWhisperRecipients("GM") 
            })
        }
        this.#saveResults = await Promise.all(this.saving).then((r) => {return {success: true, result: r}}).catch((e) => {return {success: false, result: e}})
    }

    async #messageSave(){
        if(this.chatMessageResults || this.gmRollCount){
        ChatMessage.create({
            content: `<div class="danger-zone-chat-message-title">Saving Throw Results</div><div class="danger-zone-chat-message-body">${this.chatMessageResults}` + (this.gmRollCount ? `<div>The GM rolled ${this.gmRollCount} saving throws.</div>` : '') + '</div>'
            })
        }
        if(this.gmChatMessageResults){
            ChatMessage.create({
                content: `<div class="danger-zone-chat-message-title"><i class="fas fa-radiation"></i> GM Rolled Saving Throws</div><div class="danger-zone-chat-message-body">${this.gmChatMessageResults}</div>`,
                whisper: ChatMessage.getWhisperRecipients("GM") 
            })
        }
    }

    async #rollAbilitySave(token){
        let result, roll;
        const owner = helper.getActorOwner(token), fastforward = game.settings.get(dangerZone.ID, 'saving-throw-fast-forward');
        if (!fastforward && dangerZone.MODULES.socketLibOn && owner) {
            const time = this.timeAlloted
            if(time){ 
                this.#playerPrompted.push(`${token.name} (${owner.name})`)
                const query = dangerZone.dangerZoneSocket.executeAsUser("requestSavingThrow", owner.id, token.uuid, this.type, time)
                const race = helper.wait(time)
                await Promise.race([query, race]).then((value) => {result = value})
            }
        }
        if(!result) {
            roll = await token.actor.rollSavingThrow({ability: this.type}, {chatMessage: false, configure: !fastforward})  
            dangerZone.log(false, 'Saving throw rolls', roll)
            result = roll?.[0]
        }
        const saved = (!result || result.total < this.diff) ? false : true
        !saved ? this.data.save.failed.push(token) : this.data.save.succeeded.push(token)
        const text = `<div>${token.name} <span class="danger-zone-label">${saved ? 'succeeds' : 'fails'}</span> with a ${result.total}.</div>`
        if(owner) {
            this.#chatMessageResults += text}
        else {
            this.#gmRollCount = ++this.#gmRollCount
            this.#gmChatMessageResults += text
        } 
        return result
    }
}

class scene extends executableWithFile {

    constructor(...args) {
      super(...args);
      this.setFileData([
            {id: 'image', path: this.part.background.file ?? '', random: this.part.background.randomFile ?? false},
            {id: 'overlay', path: this.part.foreground.file ?? '', random: this.part.foreground.randomFile ?? false}
        ])
    }

    /**v13
     * Object
     * the data passed to the scene update which do not invoke render of scene
     */
    #sceneData
        
    /**v13
     * Object
     * the data passed to the scene update which do not invoke render of scene
     */
    #levelData

    get active(){
        return this.part.active
    }

    get bottom(){
        return this.e.min ?? 0
    }

    get darkness(){
        return this.part.darkness.enable ? this.part.darkness.value : -1
    }

    /** @override */
    get delay(){
        return this.part.delay ? this.part.delay - 0.5 : -0.5
    }

    get e(){
        return this.part.foreground.e ? this.part.foreground.e : {type: '', min: 0, max: 0}
    }

    get globalLight(){
        return this.part.globalLight ? this.part.globalLight : ''
    }

    /** @override */
    get has(){
        return (super.has && (this.active || this.weather)) ? true : false
    }

    get hasSceneChange(){
        return Object.keys(this.sceneData).length ? true : false
    } 

    get hasLevelChange(){
        return Object.keys(this.levelData).length ? true : false
    } 

    get levelData(){
        return this.#levelData
    }

    get sceneData(){
        return this.#sceneData
    }

    get targetLevels(){
        return this.data.levelsTargeted
    }

    get top(){
        return this.e.max ?? 0
    }

    get weather(){
        return (this.data.danger.weatherIsFoundry && !this.data.danger.weather.duration) ? this.data.danger.weather.type.replace('foundry.', '') : ''
    }

    get updateOps(){
        const ops = {};
        if (this.darkness !== -1) ops.animateDarkness = this.part.darkness.animate
        return ops
    }

    get z(){
        return this.part.z
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#sceneData = {}
        this.#levelData = []
    }

    /** @override */
    async executePre(){
        if(this.data.previouslyExecuted) this.setCanceled()
        await super.executePre()
    }

    /** @override */
    async execute(){
        await super.execute()
        this.#build()
        if(this.hasLevelChange) await this.#updateLevels() 
        if(this.hasSceneChange) await this.#update();
    }

    #build() {
        if(this.active){
            const environment = {}
            if(this.darkness !== - 1) {
                environment.darknessLevel = this.darkness;
            }
            if(this.globalLight) {
                environment.globalLight = {enabled: this.globalLight === 'Y' ? true : false};
            }
            if(Object.keys(environment).length){
                this.#sceneData.environment = environment
            }
        }
        if(this.weather) this.#sceneData.weather = this.weather
        this.#buildLevels()
    }

    #buildLevels(){
        const levels = this.data.scene.levels.filter(lvl => this.targetLevels.includes(lvl.id))

        if(!levels.length) return

        for(const level of levels){

            const update = {"_id": level.id}

            //elevation updates if there is a type set
            if(this.e.type) {
                //directly set elevatoin
                if(this.e.type === 'S'){
                    const e = {}
                    if(this.bottom !== level.elevation.bottom){
                        e.bottom = this.bottom
                    } 
                    if(this.top !== level.elevation.top){
                        e.top = this.top
                    } 
                    if(Object.keys(e).length){
                        update.elevation = e
                    }
                }
                //relative elevation
                else {
                    update.elevation = {
                        bottom: level.elevation.bottom + this.bottom,
                        top:  level.elevation.top + this.top
                    }
                }
            }

            if(this.files.image && level.background.src !== this.files.image) {
                update.background = {src: this.files.image}
            }

            if(this.files.overlay && level.foreground.src !== this.files.overlay) {
                update.foreground = {src: this.files.overlay}
            }

            //if there are any changes beyond the id, push into the updates
            if(Object.keys(update).length > 1){this.#levelData.push(update)}
        }
        
    }

    async #update(){
        await this.data.scene.update(this.sceneData, this.updateOps);
    }

    async #updateLevels(){
        let hookId;
      
        const render = new Promise(resolve => {
          hookId = Hooks.once("renderApplication", rendered => {
            resolve(rendered);
          });
        });

        await this.data.scene.updateEmbeddedDocuments("Level", this.levelData);

        // Timeout after 5 seconds
        const timeout = new Promise(resolve => window.setTimeout(() => {
          Hooks.off("renderApplication", hookId);
          resolve();
        }, 3000));

        await Promise.race([render, timeout]);
    }

}

class secondaryEffect extends executableWithAnimation {
    constructor(...args) {
      super(...args);
      this.setFileData([
            {id: 'audio', path: this.part.audio?.file ?? '', random: this.part.audio?.randomFile ?? false},
            {id: 'image', path: this.part.file ?? '', random: this.part.randomFile ?? false}
        ])
    }

    get audio(){
        return this.part.audio ? this.part.audio : {}
    }
    
    get below(){
        return this.part.below 
    }
    
    get repeat(){
        return this.part.repeat
    }

    get rotate(){
        return this.part.rotate
    }

    get save(){
        return this.data.danger.save.be ? parseInt(this.data.danger.save.be) : super.save
    }

    /** @override */
    async executePre(){
        await super.executePre()
        if(this.hasSaveTargets){
            await this.#build();
        } else {
            this.setCanceled()
        }
    }

    async #build(){
        const boundaries = this.data.twinDanger ? this.data.dualBoundaries : [this.boundary]
        for (const boundary of boundaries){
            this.#buildSequence(boundary);
        }
    }

    #buildSequence(boundary){
        if(this.hasImage){
            this.replaceSequence(
                this.sequence.effect()
                    .file(this.files.image)
                    .zIndex(boundary.bottomToElevation)
                    .atLocation(boundary.center)
                    .elevation([boundary.bottom, boundary.top])
                    .mirrorX(this.flipContent('x'))
                    .mirrorY(this.flipContent('y'))
                    .scale(this.scale)
            )
            if(this.duration) this.replaceSequence(this.sequence.duration(this.duration))
            if(this.repeat) this.replaceSequence(this.sequence.repeats(this.repeat))
            if(this.rotate) this.replaceSequence(this.sequence.randomRotation())
            if(this.below) this.replaceSequence(this.sequence.belowTokens())
        }
        if(this.hasAudio){
            this.replaceSequence(
                this.sequence.sound()
                    .file(this.files.audio)
                    .volume(this.audio.volume)
            )
        }
    }

} 

class sound extends executableWithFile {

    constructor(...args) {
      super(...args);
      this.setFileData([
            {id: 'audio', path: this.part.file ?? '', random: this.part.randomFile ?? false}
        ])
    }

    /**v13
     * array
     * the array of sound documents returned by the create document method
     */
    #sounds

    get easing(){
        return this.part.easing
    } 

    get effects(){
        return this.part.effects
    }

    get hidden(){
        return this.part.hidden
    }

    get #soundData() {
        const sound = {
            elevation: this.boundary.bottomToElevation,  
            easing: this.easing,
            effects: this.effects,
            flags: this.data.flag,
            hidden: this.hidden,
            locked: this.locked,
            levels: this.levels,
            path: this.files.audio,
            radius: this.radius,
            volume: this.volume, 
            walls: this.walls, 
            x: this.boundary.center.x,
            y: this.boundary.center.y
        }
        return sound
    }

    get locked(){
        return this.part.locked
    }

    get radius(){
        return this.part.radius
    } 

    get walls(){
        return this.part.walls
    } 

    async initialize(){
        await super.initialize()
        this.#sounds = []
    }

    /** @override */
    async execute() {
        this.#sounds = await this.data.scene.createEmbeddedDocuments("AmbientSound",[this.#soundData]);
    }

}

class sourceEffect extends executableWithAnimation {

    constructor(...args) {
      super(...args);
      this.setFileData([
            {id: 'audio', path: this.part.audio?.file ?? '', random: this.part.audio?.randomFile ?? false},
            {id: 'image', path: this.part.file ?? '', random: this.part.randomFile ?? false}
        ])
    }    

    get audio(){
        return this.part.audio ? this.part.audio : {}
    }

    get hasSourceTargets(){
        return this.sourcesSelected.length ? true : false
    }

    get repeat(){
        return this.part.repeat
    }

    get rotate(){
        return this.part.rotate
    }

    get save(){
        return this.data.danger.save.se ? parseInt(this.data.danger.save.se) : super.save
    }

    /** @override */
    async executePre(){
        await super.executePre()
        if (!this.hasSourceTargets) return this.setCanceled()
        if(this.hasSaveTargets){
            await this.#build();
        }
    }

    async #build(){
        for (const source of this.sourcesSelected){
            const docBound = dimensionBoundary.documentBoundary(source, this.data.scene)
            const bound = !this.hasOffset ? docBound : dimensionBoundary.offsetBoundary(docBound, this.data.offset, this.offset, this.data.scene)
            this.#buildSequence(bound);
        }
    }

    #buildSequence(boundary){
        if(this.hasImage){
            this.replaceSequence(
                this.sequence.effect()
                    .file(this.files.image)
                    .zIndex(boundary.bottomToElevation)
                    .atLocation(boundary.center)
                    .elevation([boundary.bottom, boundary.top])
                    .mirrorX(this.flipContent('x'))
                    .mirrorY(this.flipContent('y'))
                    .scale(this.scale)
            )
            if(this.duration) this.replaceSequence(this.sequence.duration(this.duration))
            if(this.repeat) this.replaceSequence(this.sequence.repeats(this.repeat))
            if(this.rotate) this.replaceSequence(this.sequence.randomRotation())
        }
        if(this.hasAudio){
            this.replaceSequence(
                this.sequence.sound()
                .file(this.files.audio)
                .volume(this.audio.volume)
            )
        }
    }

} 

class spawn extends executable {
    /**v13
     * String
     * the name of the actor sent to the spawn process
     */
    #actor 

    /**
     * v13
     * portal class
     * holds the portal created by this part
     */
    #portal

    /**v13
     * rolltable class
     * holds the rolltable used to get the actor name
     */
    #rollTable

    /**
     * roll
     * result of the roll on the table
     */
    #rollResult

    get actor(){
        return this.#actor
    }

    get actorOrTableName(){
        return this.part.actor
    }

    get color(){
        return this.part.color
    }

    get duplicates(){
        return this.part.duplicates
    }

    get has(){
        return (super.has && this.actorOrTableName) ? true : false
    }

    get hasActor(){
        return this.actor ? true : false
    }

    get isRolltable(){
        return this.part.isRolltable
    }

    get portal(){
        return this.#portal
    }

    get settings(){
        return this.duplicates ? {"count": this.duplicates} : {"count": 1}
    }

    get location(){
        return {x:this.boundary.center.x, y:this.boundary.center.y, elevation: this.boundary.bottomToElevation}
    }

    get range(){
        return this.part.range ? this.part.range : this.data.range
    }

    get rolltable(){
        return this.#rollTable
    }

    get texture(){
        return game.actors.getName(this.actor)?.thumbnail
    }

    get updates(){
        const updates = {token: {level: this.levels}}
        if(this.tag) updates.token['flags'] = {"tagger":this.taggerTag}
        return updates
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#actor = ''
        this.#portal = undefined
        this.#rollTable = undefined
        this.data.initializeSpawn()
    }

    async #build(){
        const obj = Object.assign(this.settings, {updateData: this.updates});
        this.#portal = await new Portal()
        //if(this.color) this.data.spawn.portal = this.data.spawn.portal.color(this.color)
        //if(this.texture) this.data.spawn.portal = this.data.spawn.portal.texture(this.texture)
        this.#portal = this.#portal.addCreature(this.actor, obj).origin(this.location).setLocation(this.location)//.range(this.range)
    }

    /** @override */
    async execute(){
        await super.execute()
        const token = await this.#getToken();
        if(token) {
            await this.#build()
            await this.#spawn()
        }
    }

    async #getToken(){
        if(!this.hasActor) await this.#setActor();
        const token = this.hasActor ? await game.actors.getName(this.actor).getTokenDocument() : ''
        return token
    }
    
    async #setActorFromRollTable(){
        this.#rollTable = game.tables.getName(this.actorOrTableName);
        if(!this.rolltable) return
        this.#rollResult = await this.rolltable.roll(); 
        this.#actor = this.#rollResult.results[0].name;
    }

    async #setActor(){
        this.isRolltable ? await this.#setActorFromRollTable() : this.#actor = this.actorOrTableName
    }

    async #spawn(){
        const tokens = await this.portal.spawn();
        this.data.updateSpawn(tokens, this.part.mutate)
        this.data.fillSources()
    }
}

class  tokenEffect extends executableWithAnimation {

    get below(){
        return this.part.below
    }   

    get save(){
        return this.data.danger.save.te ? parseInt(this.data.danger.save.te) : super.save
    }

    /** @override */
    async executePre(){
        await super.executePre()
        this.#build()
    }

    async #build(){
        for(const target of this.targets) {
            this.#addToSequence(target)
        }
    }

    #addToSequence(target){
        this.replaceSequence(
            this.sequence.effect()
                .file(this.files.image)
                .attachTo(target, {bindElevation: true})
                .scale(this.scale)
        )
        if(this.duration) {
            this.replaceSequence(
                this.sequence.duration(this.duration)   
                    .fadeOut(500)
            )
        } else {
            this.replaceSequence(this.sequence.persist())
        }
        if(this.below) this.replaceSequence(this.sequence.belowTokens())
    }
}

class tokenMove extends executable {
    
    /**v13
     * array
     * the update data passed into the token update call
     */
    #tokenUpdates

    #postUpdate

    get e(){
        return this.part.e
    }

    get flag(){
        return this.part.flag
    }

    get hz(){
        return this.part.hz
    }

    get sToT(){
        return this.part.sToT
    }

    get tiles(){
        return this.part.tiles
    }

    get walls(){
        return this.part.walls
    }

    get updateOptions(){
        const opts = this.flag ? {dangerZoneMove: true} : {};
        if(this.teleport){
            opts.teleport = true;
            opts.forced = true;
        }
        if(!this.walls){
            opts.constrainOptions = {ignoreWalls:true}
        }
        return opts
    }

    get v(){
        return this.part.v
    }

    get has(){
        return (super.has && (this.movesTargets || this.sToT)) ? true : false
    }

    get hasSourceToTarget(){
        return this.sToT
    }

    /**The level to move token to, based on part levels settings
     * 
     * @returns string level id
     */
    get moveLevel(){
        let level
        switch(this.part.levels){
            case 'D':
                level = this.data.levelAdded 
                break;
            case 'Z':
                level = this.data.levelSingleZone 
                break;
            case 'T':
                level = this.data.levelSingle
                break;
            default:
                level = ''
        }
        return level
    }

    get movesTargets(){
        return (this.v?.dir || this.hz?.dir || this.e?.type  || this.part.levels) ? true : false
    }

    get save(){
        return this.data.danger.save.tm ? parseInt(this.data.danger.save.tm) : super.save
    }
    
    get targets(){
        let targets = super.targets
        if(this.sToT) targets = targets.concat(this.sources.filter(s => targets.find(t => t.id !== s.id))) 
        return targets
    }

    get teleport(){
        return this.part.teleport
    }

    get tokenUpdates(){
        return this.#tokenUpdates
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#tokenUpdates = []
    }

    /** @override */
    async execute() {
        if(this.movesTargets || (this.sToT && this.data.hasSources)){
            this.#build()
            await this.#update()
        }
    }

    #build(){
        for (const token of this.targets) { 
            const update = {"_id": token.id,};

            //move the level if there is a setting to do so.
            const level = this.moveLevel               
            if(level){
                update['level'] = level
            }

            //set height, width, and elevation constants, which may be assigned randomly over a range.
            const h = this.#getV();
            const w = this.#getHz();
            const amtE = this.#getE();
            
            //set variables for use in the final update
            let e, x, y;

            //identify is source to target and a source
            const isSToTSource = this.sToT && this.sources.some(s => s.id === token.id);

            //when source to target is set and this token is a source - move the source to the target
            if(isSToTSource){
                let location = this.boundary.center;
                let tokenBoundary = dimensionBoundary.documentBoundary(token, this.data.scene);

                //given various token sizes, calculate the differ for use in the final placement of token in the new location
                const adjX = tokenBoundary.center.x - tokenBoundary.A.x;
                const adjY = tokenBoundary.center.y - tokenBoundary.A.y;

                //place source in new location
                x = location.x - adjX; 
                y = location.y - adjY;
                e = this.boundary.bottomToElevation;
            } 
            
            //else if the targets are moved
            else if (this.movesTargets) {

                //calculate the grid coordinates based on the grid shift
                const shift =  point.shiftPoint(token, {w: w, h: h})
                const adjE = this.e.type === 'S' ? amtE : token.elevation + amtE;

                x = shift.x; 
                y = shift.y;
                e = adjE;

                //record the token movement into the executor data for reference by other parts
                this.data.tokenMovement.push({tokenId: token.id, hz: Math.abs(w), v: Math.abs(h), e: Math.abs(adjE - token.elevation)})
            }

            //get the sceneBoundary, and then perform updates that ensure token is not moved off of the scene
            const { x: xBounds, y: yBounds } = this.data.sceneBoundary

            x = Math.min(Math.max(x, xBounds.min), xBounds.max);
            y = Math.min(Math.max(y, yBounds.min), yBounds.max);

            //merge the updates and add to the final update
            this.#tokenUpdates.push(
                Object.assign(update, {
                "x": x,
                "y": y, 
                "elevation": e
                })
            );
        }
    }

    #getE(){
        return this.e?.type ? helper.pickRandom(this.e.min,this.e.max) : 0
    }
    
    #getHz(){
        if(!this.hz?.dir) return 0
        const adjH = (this.hz.dir === "D" || (this.hz.dir === "R" && Math.round(Math.random()))) ? -1 : 1
        return (helper.pickRandom(this.hz.min,this.hz.max)  * adjH)
    }

    #getV(){
        if(!this.v?.dir) return 0
        const adjV = (this.v.dir === "U" || (this.v.dir === "R" && Math.round(Math.random()))) ? -1 : 1
        return (helper.pickRandom(this.v.min,this.v.max) * adjV)
    }

    async #update(){
        const opts = this.flag ? {dangerZoneMove: true} : {};
        if(this.teleport){
            opts.teleport = true;
            opts.forced = true;
        }
        this.#postUpdate = await this.data.scene.updateEmbeddedDocuments("Token", this.tokenUpdates, this.updateOptions);
    }


}

class tokenSays extends executable {  

    get audio(){
        return {
            source: !this.isChat ? this.part.fileName : this.part.paired?.fileName,
            compendium: !this.isChat ? this.part.compendiumName : this.part.paired?.compendiumName,
            quote: !this.isChat ? this.part.fileTitle : this.part.paired?.fileTitle
         }
    }

    get chat(){
        return {
            source: this.isChat ? this.part.fileName : this.part.paired?.fileName,
            compendium: this.isChat ? this.part.compendiumName : this.part.paired?.compendiumName,
            quote: this.isChat ? this.part.fileTitle : this.part.paired?.fileTitle
         }
    }

    get fileType(){
        return this.part.fileType
    }
    
    get has(){
        return (super.has && this.fileType && (this.chat.quote || this.chat.source || this.audio.quote || this.audio.source )) ? true : false
    }

    get isChat(){
        return this.fileType === 'rollTable' ? true : false
    }

    get saysData(){
        return {
            audio: this.audio,
            chat: this.chat,
            suppress: {
                bubble: this.suppressChatbubble,
                message: this.suppressChatMessage,
                quotes: this.suppressQuotes
            },
            volume: this.volume
        }
    }

    get save(){
        return this.data.danger.save.ts ? parseInt(this.data.danger.save.ts) : super.save
    }

    get spawn(){
        return this.part.spawn ?? false
    }

    get suppressChatbubble(){
        return this.part.suppressChatbubble ? true : false
    } 

    get suppressChatMessage(){
        return this.part.suppressChatMessage ? true : false
    } 

    get suppressQuotes(){
        return this.part.suppressQuotes ? true : false
    } 

    get targets(){
        let tg = super.targets
        if(dangerZone.MODULES.portalOn && this.spawn) tg = tg.concat(this.data.spawn.tokens)
        return tg
    }

    get volume(){
        return this.part.volume ? this.part.volume : 0.50
    }

    /** @override */
    async execute() {
        await super.execute()
        for (const token of this.targets) { 
            await game.modules.get("token-says").api.saysDirect(token.id, '', this.data.scene.id, this.saysData);
        }
    }
}

class wall extends executable {
    /**v13
     * array
     * the array of update data passed into the wall update call
     */
    #wallUpdates

    get bottom(){
        return this.part.bottom
    }

    get dir(){
        return this.part.dir
    }

    get door(){
        return this.part.door
    }

    get doorSound(){
        return this.part.doorSound
    }

    get ds(){
        return this.part.ds ?? 0
    }

    get has(){
        return (super.has && (this.top || this.right || this.bottom || this.left)) ? true : false
    }

    get left(){
        return this.part.left
    }

    get light(){
        return FVTTSENSETYPES[this.part.light]
    }

    get move(){
        return FVTTMOVETYPES[this.part.move]
    }

    get random(){
        return this.part.random
    }

    get right(){
        return this.part.right
    }

    get save(){
        return this.data.danger.save.wall ? parseInt(this.data.danger.save.wall) : super.save
    }

    get sense(){
        return FVTTSENSETYPES[this.part.sense]
    }

    get sound(){
        return FVTTSENSETYPES[this.part.sound]
    }

    get threshold(){
        return this.part.threshold ?? {}
    }

    get top(){
        return this.part.top
    }

    get wallUpdates(){
        return this.#wallUpdates
    }

    /** @override */
    async initialize(){
        await super.initialize()
        this.#wallUpdates = []
    }

    /** @override */
    async execute(){
        await super.execute()
        if(this.hasSaveTargets){
            this.#build();
            if(this.wallUpdates.length) await this.data.scene.createEmbeddedDocuments("Wall",this.wallUpdates)
        }
        this.data.fillSourceAreas()
    }

    #build(){
        if(this.top && this.randomize()) this.#wallUpdates.push(this.#getWallData(this.boundary.A, {x: this.boundary.B.x, y: this.boundary.A.y}))
        if(this.right && this.randomize()) this.#wallUpdates.push(this.#getWallData({x: this.boundary.B.x, y: this.boundary.A.y}, this.boundary.B))
        if(this.bottom && this.randomize()) this.#wallUpdates.push(this.#getWallData(this.boundary.B, {x: this.boundary.A.x, y: this.boundary.B.y}))
        if(this.left && this.randomize()) this.#wallUpdates.push(this.#getWallData({x: this.boundary.A.x, y: this.boundary.B.y}, this.boundary.A))
    }

    #getWallData(start, end){
        const wall = {
            c:[start.x, start.y, end.x, end.y],
            dir: this.dir,
            door: this.door,
            doorSound: this.doorSound,
            ds: this.ds,
            move: this.move,
            sight: this.sense,
            sound: this.sound,
            levels: this.levels,
            light: this.light,
            threshold: this.threshold,
            flags: this.data.flag
        }
        if(dangerZone.MODULES.taggerOn && this.tag) wall.flags['tagger'] = this.taggerTag
        return wall;
    }  
}

class weather extends executable{
    
    get duration(){
        return this.part.duration
    }

    get has(){
        return (super.has && this.type && !this.data.previouslyExecuted) ? true : false
    }

    get animations(){
        return this.part.animations ? [this.part.animations] : []
    }

    get density(){
        return this.part.density 
    }

    get direction(){
        return this.part.direction 
    }

    get flagName(){
        return this.duration ? this.data.id : this.data.zone.dangerId
    }

    get fxEffect(){
        const currentEffects = this.data.scene.getFlag('fxmaster', "effects") ?? {}
        const flag = currentEffects[this.flagName] ?? currentEffects[`core_${this.type}`] //workaround because name doesn't seem to be used as the flag key in v13
        return flag
    }

    get isFoundryType(){
        return this.part.type.includes('foundry.') ? true : false
    }

    get lifetime(){
        return this.part.lifetime 
    }

    get alpha(){
        return this.part.alpha 
    }

    get settings(){
        const obj = {};
        if(this.animations.length) obj['animations'] = this.animations;
        if(this.density !== undefined) obj['density'] = this.density;
        if(this.direction !== undefined) obj['direction'] = this.direction;
        if(this.lifetime !== undefined) obj['lifetime'] = this.lifetime;
        if(this.alpha !== undefined) obj['alpha'] = this.alpha;
        if(this.scale !== undefined) obj['scale'] = this.scale;
        if(this.speed !== undefined) obj['speed'] = this.speed;
        if(this.tint !== undefined) obj['tint'] = this.tint;
        return obj
    }

    get scale(){
        return this.part.scale 
    }

    get speed(){
        return this.part.speed 
    }

    get tint(){
        return this.part.tint 
    }
    
    get type(){
        return this.part.type.replace('foundry.','')
    }

    /** @override */
    async execute(){
        if(this.isFoundryType && this.duration) {
            game.canvas.weather.initializeEffects(CONFIG.weatherEffects[this.type])
            game.socket.emit('module.danger-zone', {weather: {sceneId: this.data.scene.id, play: this.type}})
        } else if(dangerZone.MODULES.fxMasterOn) {
            if(!this.fxEffect)  {
                    Hooks.call("fxmaster.switchParticleEffect", {
                    name: this.flagName,
                    type: this.type,
                    options: this.settings
                });
            }
        }
        this.#for();
    }

    async #for(){
        if(this.duration) await helper.wait(this.duration);
        await this.#off();
    }

    async #off(){ 
        if(this.duration) {
            if(this.isFoundryType){       
                game.socket.emit('module.danger-zone', {weather: {stop: true}})
                game.canvas.weather.clearEffects()
            }
            else if(dangerZone.MODULES.fxMasterOn) {
                if(this.fxEffect) {
                    Hooks.call("fxmaster.switchParticleEffect", {
                        name: this.flagName,
                        type: this.type
                    });
                }
            }
        }
    }
}
