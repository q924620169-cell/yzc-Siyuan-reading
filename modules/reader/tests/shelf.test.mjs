import test from'node:test';import assert from'node:assert/strict';import{compareBooks}from'../src/shelf-ui.js';
import {Library} from '../src/storage.js';

test('concurrent drops add memberships once and undo changes only its list',async()=>{
 const library=new Library();
 const book={id:'book',lists:[],file:'assets/original.pdf',progress:17};
 library.books=[book];
 let writes=0;
 library.update=async(book,patch)=>{await Promise.resolve();Object.assign(book,patch);writes++;};
 const change=marked=>new Map([[book.id,marked]]);
 const [first,second,duplicate]=await Promise.all([
  library.setMembership('A',change(true)),
  library.setMembership('B',change(true)),
  library.setMembership('A',change(true)),
 ]);
 assert.equal(first.has(book.id),true);
 assert.equal(second.has(book.id),true);
 assert.equal(duplicate.size,0);
 assert.deepEqual(book.lists,['A','B']);
 assert.equal(writes,2);
 await library.setMembership('A',change(false));
 assert.deepEqual(book,{id:'book',lists:['B'],file:'assets/original.pdf',progress:17});
});
test('shelf sorts naturally with secondary ties and missing dates last in both directions',()=>{const books=[{id:'1',title:'第10篇',lists:['B'],published:10},{id:'2',title:'第2篇',lists:['B'],published:10},{id:'3',title:'没有日期',lists:['A'],published:0}];assert.deepEqual([...books].sort((a,b)=>compareBooks(a,b,{primary:'published',direction:'desc',secondary:'title'})).map(b=>b.id),['1','2','3']);assert.deepEqual([...books].sort((a,b)=>compareBooks(a,b,{primary:'published',direction:'asc',secondary:'title'})).map(b=>b.id),['2','1','3']);assert.equal(compareBooks({...books[0],lists:['B','A']},{...books[0],lists:['A','B']},{primary:'lists',direction:'asc'}),0);});
