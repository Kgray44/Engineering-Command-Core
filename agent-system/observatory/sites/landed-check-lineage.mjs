import {isRevision} from './github.mjs';

// The observed same-PR advance binds each unpublished predecessor. A legacy
// single-hop advance instead records only the prior PR head.
export function observedAdvanceParent(advance) {
  const chain=advance?.chain;
  if(!isRevision(advance?.prior)||!isRevision(advance?.candidate)||advance.prior===advance.candidate)return null;
  if(chain===undefined)return advance.prior;
  if(!Array.isArray(chain)||chain.length<1||chain.length>3||!chain.every(isRevision)||
    chain.includes(advance.prior)||new Set(chain).size!==chain.length||chain.at(-1)!==advance.candidate)return null;
  return chain.at(-2)??advance.prior;
}
