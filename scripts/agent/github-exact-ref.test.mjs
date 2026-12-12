import assert from 'node:assert/strict';
import {test} from 'node:test';
import {githubExactRefPublisher} from './github-exact-ref.mjs';
import {advanceReviewedPullHead} from './same-pull-advance.mjs';

const repository='Kgray44/treasurehuntSoT', token='ghs_'+ 'x'.repeat(24);
const branch='aads/repair-pr/'+crypto.randomUUID(), ref='refs/heads/'+branch;
const prior='a'.repeat(40), middle='b'.repeat(40), candidate='c'.repeat(40), tree='d'.repeat(40);
const body=data=>({ok:true,json:async()=>data});

for(const scenario of ['confirmed','response lost','wrong receipt with exact readback','ambiguous','unavailable','head changed during mutation','unqualified']) {
  test('staged no-force GitHub expected-head mutation: '+scenario,async()=>{
    let calls=0, mutations=0, authorized=false, head=prior;
    const read=async (url,options)=>{
      calls++;
      assert.equal(url,'https://api.github.com/graphql');
      assert.equal(options.headers.authorization,'Bearer '+token);
      assert.equal(options.redirect,'error');
      const {query,variables}=JSON.parse(options.body);
      if(query.startsWith('query')){
        assert.deepEqual(variables,{owner:'Kgray44',name:'treasurehuntSoT'});
        return body({data:{repository:{id:'R_demo',nameWithOwner:scenario==='unqualified'?'other/project':repository}}});
      }
      mutations++;
      assert.ok(authorized);
      assert.match(query,/updateRefs\(input:\$input\)/u);
      const {clientMutationId,repositoryId,refUpdates}=variables.input;
      assert.equal(repositoryId,'R_demo');
      assert.match(clientMutationId,/^[a-f0-9-]{36}$/u);
      assert.deepEqual(refUpdates,[{name:ref,beforeOid:prior,afterOid:candidate,force:false}]);
      if(scenario==='unavailable')return {ok:false,status:403};
      if(scenario==='ambiguous')throw Error('transport unavailable');
      if(scenario==='head changed during mutation') {
        head=middle;
        return body({errors:[{message:'The ref no longer points to the expected head'}]});
      }
      head=candidate;
      if(scenario==='response lost')throw Error('connection lost after provider write');
      return body({data:{updateRefs:{clientMutationId:scenario==='wrong receipt with exact readback'?'wrong':clientMutationId}}});
    };
    const publishExact=await githubExactRefPublisher({repository,token,read});
    const expected=['confirmed','response lost','wrong receipt with exact readback'].includes(scenario)?'submitted':
      scenario==='unqualified'?'failed':'unknown';
    const outcome=await advanceReviewedPullHead({branch,prior,candidate,expectedTree:tree,
      remote:'https://github.com/'+repository+'.git',
      read:async args=>args[0]==='ls-remote'?head+'\t'+ref:
        [args.at(-1),args.at(-1)===middle?prior:middle,tree].join(' '),
      chain:[middle,candidate],requireExact:true,publishExact,
      authorize:async()=>{authorized=true;return true;},
      publish:async()=>assert.fail('no Git push fallback for an exact staged ref update'),
    });
    assert.equal(outcome.status,expected);
    assert.equal(mutations,scenario==='unqualified'?0:1);
    assert.equal(calls,mutations+1);
  });
}
