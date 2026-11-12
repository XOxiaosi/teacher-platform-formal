import {describe,it,expect} from 'vitest';
import {moneyPresentation} from '../../../src/app/teaching-runtime/money-presentation.js';
import {sourceNumber,hasSourceAmount} from '../../../src/app/teaching-runtime/source-numbers.js';
describe('money unit and explicit number evidence',()=>{
 it('keeps yuan and cents unambiguous without a second division',()=>{
  const paidAt=new Date('2026-11-01T00:00:00Z');
  expect(moneyPresentation({items:[{amount:2000,amountCents:200000,unitPriceCents:20000,paidAt}]})).toEqual({items:[{amount:2000,amountCents:200000,unitPriceCents:20000,paidAt,paidAtDisplay:'2026-11-01（北京时间）',amountUnit:'元',amountDisplay:'2000.00元',amountCentsUnit:'分',amountCentsDisplay:'2000.00元',unitPriceCentsUnit:'分/节',unitPriceDisplay:'200.00元/节'}]});
  expect(moneyPresentation({paidAt:'2026-11-12T16:00:00.000Z'})).toMatchObject({paidAtDisplay:'2026-11-13（北京时间）'});
 });
 it('reads explicit Chinese values and rejects ambiguous omissions',()=>{
  expect(sourceNumber('两千')).toBe(2000);expect(sourceNumber('二千零五')).toBe(2005);expect(sourceNumber('两千五')).toBeUndefined();
  expect(sourceNumber('二点五')).toBe(2.5);expect(sourceNumber('二点')).toBeUndefined();expect(sourceNumber('二点五点六')).toBeUndefined();
  expect(hasSourceAmount('张三交了两千块学费',2000)).toBe(true);expect(hasSourceAmount('张三交了两千块学费',20)).toBe(false);
  expect(hasSourceAmount('张三高二交费',2)).toBe(false);
 });
});
