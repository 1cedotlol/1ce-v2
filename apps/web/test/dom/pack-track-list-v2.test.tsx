// Behavior tests for the pack track list on touch screens (T161): a track
// moves only after the finger rests on it for a second, so scrolling a pack
// on a phone never changes its order. Mouse drags still start at once.
import React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import PackTrackListV2 from '../../src/pack-track-list-v2';
import type {LibraryBeatV2} from '../../src/project-read-v2';

const tracks=['One','Two','Three'].map((title,index)=>({
 id:'t'+(index+1),owner_id:7,title,audio_file_id:index+1,cover_file_id:null,stems_file_id:null,
 pack_count:1,created_at:'2026-11-01T10:00:00Z',library_visible:true
}) as unknown as LibraryBeatV2);

type ListProps=React.ComponentProps<typeof PackTrackListV2>;
function renderList(props:Partial<ListProps>={}){
 const handlers={onPlay:vi.fn(),onOpen:vi.fn(),onMenu:vi.fn(),onReorder:vi.fn()};
 render(<PackTrackListV2 tracks={tracks} current={null} playing={false} reorderDisabled={false} {...handlers} {...props}/>);
 return handlers;
}

/** A pointer event at page position y, like a finger or a mouse would send it. */
function pointer(type:string,{pointerId=1,pointerType='touch',x=10,y=25,button=0}={}){
 const event=new PointerEvent(type,{bubbles:true,cancelable:true,pointerId,pointerType,isPrimary:true,button,clientX:x,clientY:y});
 Object.defineProperty(event,'pageY',{value:y});
 return event;
}
const send=(target:Element,type:string,options:Parameters<typeof pointer>[1]={})=>fireEvent(target,pointer(type,options));
const wait=(ms:number)=>act(()=>{vi.advanceTimersByTime(ms);});
const play=(title:string)=>screen.getByRole('button',{name:'Play '+title});
const reordering=()=>document.querySelector('.v2-track-reordering')!==null;
const lifted=()=>document.querySelector('.v2-track-lifted .beat-track-play')?.getAttribute('aria-label')??null;
const touchMove=(target:Element)=>{
 const event=new Event('touchmove',{bubbles:true,cancelable:true});
 target.dispatchEvent(event);
 return event.defaultPrevented;
};

beforeEach(()=>{
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 // Rows are 50px tall and stacked from the top of the page.
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
  const index=this.parentElement?Array.from(this.parentElement.children).indexOf(this):0;
  return {x:0,y:index*50,top:index*50,bottom:index*50+50,left:0,right:320,width:320,height:50,toJSON:()=>({})} as DOMRect;
 });
});
afterEach(()=>{cleanup();vi.useRealTimers();});

describe('Pack track list: touch',()=>{
 it('plays a track on a quick tap',()=>{
  const list=renderList();
  send(play('One'),'pointerdown');
  wait(150);
  send(play('One'),'pointerup');
  fireEvent.click(play('One'),{detail:1});
  expect(list.onPlay).toHaveBeenCalledWith(tracks[0]);
  expect(list.onMenu).not.toHaveBeenCalled();
  expect(list.onReorder).not.toHaveBeenCalled();
 });

 it('scrolls instead of dragging when the finger moves before one second',()=>{
  const list=renderList();
  const one=play('One');
  send(one,'pointerdown');
  wait(200);
  send(one,'pointermove',{y:45});
  wait(1500);
  expect(reordering()).toBe(false);
  expect(touchMove(one)).toBe(false);
  send(one,'pointermove',{y:85});
  send(one,'pointerup',{y:85});
  expect(list.onReorder).not.toHaveBeenCalled();
  // The browser cancels the pointer when it starts scrolling the page.
  send(one,'pointerdown');
  wait(300);
  send(one,'pointercancel');
  wait(1500);
  expect(reordering()).toBe(false);
  expect(list.onReorder).not.toHaveBeenCalled();
 });

 it('lifts a track after a one second hold and moves it with the finger',()=>{
  const list=renderList();
  const one=play('One');
  send(one,'pointerdown');
  wait(999);
  expect(reordering()).toBe(false);
  wait(1);
  expect(lifted()).toBe('Play One');
  expect(touchMove(one)).toBe(true);
  send(one,'pointermove',{y:85});
  send(one,'pointerup',{y:85});
  expect(list.onReorder).toHaveBeenCalledWith('t1','t2');
  fireEvent.click(one,{detail:1});
  expect(list.onPlay).not.toHaveBeenCalled();
  expect(list.onMenu).not.toHaveBeenCalled();
  expect(touchMove(one)).toBe(false);
 });

 it('opens the track menu when a held track is released in place',()=>{
  const list=renderList();
  const one=play('One');
  send(one,'pointerdown');
  wait(1000);
  send(one,'pointerup');
  expect(list.onMenu).toHaveBeenCalledTimes(1);
  expect(list.onMenu.mock.calls[0][1]).toBe(tracks[0]);
  expect(fireEvent.touchEnd(one)).toBe(false);
  fireEvent.click(one,{detail:1});
  expect(list.onPlay).not.toHaveBeenCalled();
  expect(list.onReorder).not.toHaveBeenCalled();
  expect(reordering()).toBe(false);
 });

 it('waits for the finger to lift before showing the long press menu',()=>{
  const list=renderList();
  const one=play('One');
  send(one,'pointerdown');
  wait(500);
  expect(fireEvent.contextMenu(one)).toBe(false);
  expect(list.onMenu).not.toHaveBeenCalled();
  wait(100);
  send(one,'pointerup');
  expect(list.onMenu).toHaveBeenCalledTimes(1);
  expect(list.onMenu.mock.calls[0][1]).toBe(tracks[0]);
  expect(fireEvent.touchEnd(one)).toBe(false);
  fireEvent.click(one,{detail:1});
  expect(list.onPlay).not.toHaveBeenCalled();
  expect(list.onReorder).not.toHaveBeenCalled();
 });
});

describe('Pack track list: mouse and read-only lists',()=>{
 it('still drags a track with the mouse right away',()=>{
  const list=renderList();
  const one=play('One');
  send(one,'pointerdown',{pointerType:'mouse'});
  send(one,'pointermove',{pointerType:'mouse',y:85});
  expect(lifted()).toBe('Play One');
  send(one,'pointerup',{pointerType:'mouse',y:85});
  expect(list.onReorder).toHaveBeenCalledWith('t1','t2');
  fireEvent.click(one,{detail:1});
  expect(list.onPlay).not.toHaveBeenCalled();
 });

 it('opens the menu at once on a list that cannot be reordered',()=>{
  const list=renderList({reorderDisabled:true});
  const one=play('One');
  send(one,'pointerdown');
  fireEvent.contextMenu(one);
  expect(list.onMenu).toHaveBeenCalledTimes(1);
  wait(1000);
  expect(reordering()).toBe(false);
 });
});

describe('Pack track list: selection',()=>{
 it('gives the click to the selection before playing',()=>{
  const onSelect=vi.fn(()=>true);
  const list=renderList({onSelect,selected:new Set(['beat:t2'])});
  fireEvent.click(play('One'),{detail:1});
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(list.onPlay).not.toHaveBeenCalled();
  expect(play('Two').closest('li')?.getAttribute('data-v2-selected')).toBe('true');
  expect(play('One').closest('li')?.getAttribute('data-v2-selected')).toBeNull();
 });

 it('reorders with the mouse without touching the selection',()=>{
  const onSelect=vi.fn(()=>true);
  const list=renderList({onSelect,selected:new Set(['beat:t1','beat:t2'])});
  const one=play('One');
  send(one,'pointerdown',{pointerType:'mouse'});
  send(one,'pointermove',{pointerType:'mouse',y:85});
  send(one,'pointerup',{pointerType:'mouse',y:85});
  fireEvent.click(one,{detail:1});
  expect(list.onReorder).toHaveBeenCalledWith('t1','t2');
  expect(onSelect).not.toHaveBeenCalled();
  expect(list.onPlay).not.toHaveBeenCalled();
 });

 it('stays a plain list when nobody can select (share link page)',()=>{
  renderList();
  expect(document.querySelector('[data-v2-home-project]')).toBeNull();
 });
});
