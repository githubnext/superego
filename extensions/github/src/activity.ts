// GitHub activity shared by daemon and pane. URLs identify items, including /deployments/<numeric id> (API identity, not necessarily a web link).
export const ACTIVITY = 'github-activity' // pane {url?:string, job?:number}
export const BROWSE = 'github.browse' // method {cwd:string, kind:Kind} -> Listing
export const INSPECT = 'github.inspect' // method {url:string} -> Detail; pr = post-merge delivery + related issues
export const LOG = 'github.log' // method {url:string, job:number, attempt:number} -> {text:string}
export const FOLLOW = 'github.follow' // action {thread:string,url:string,remove?:boolean,events?:string[],wake?:boolean}; attach, replace watch or detach. PR = delivery only (PR must also be attached separately).
export const ACTIVITY_NOTICE = 'github.activity' // {url:string, headline:string, detail?:string, job?:number}
export type Kind = 'issue' | 'pr' | 'run' | 'deployment'
export type Item = {kind:Kind; url:string; title:string; id:number; state:string; tone:'pass'|'fail'|'pending'|'quiet'; sha?:string; branch?:string; attempt?:number; updated?:string; subtitle?:string; webUrl?:string}
export type Listing = {repo:string; items:Item[]}
export type Step = {name:string; number:number; state:string; tone:Item['tone']}
export type Job = Step & {id:number;steps:Step[];url:string}
export type Detail = {item:Item; body?:string; labels?:string[]; assignees?:string[]; comments?:{author:string;body:string;at:string}[]; jobs?:Job[]; related?:Item[]; mergeSha?:string; mergedAt?:string; delivery?:Item[]; evidence?:string; warning?:string}
export type Follow = {url:string; item:Item; events:string[]; wake:boolean; error?:string; checkedAt:number}
// GithubFacts.activity?: Follow[]; version 1.6.0
export const choices = {issue:{comments:'New comment',state:'Closed or reopened'},run:{finished:'Run finishes'},deployment:{status:'Deployment status changes'},pr:{failure:'A run or deployment fails',ci:'Main CI finishes',deployment:'Deployment status changes'}}

export const PREVIEW = 'github.preview'
export type Preview = { title: string; state: string; summary: string }
