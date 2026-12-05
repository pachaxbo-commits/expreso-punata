import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  getUnionMemberCategoryLabel,
  getUnionMemberCategoryOptions,
} from '../../src/modules/union/memberCategories.ts'

test('categorías nuevas del afiliado presentan exactamente las tres opciones solicitadas', () => {
  assert.deepEqual(getUnionMemberCategoryOptions().map(({ value, label }) => ({ value, label })), [
    { value: 'propietario_transporte', label: 'Propietario' },
    { value: 'hijo_propietario', label: 'Hijo de propietario' },
    { value: 'conductor', label: 'Chofer' },
  ])
})

test('categorías elegidas se muestran con su nombre y conserva la categoría histórica General', () => {
  assert.equal(getUnionMemberCategoryLabel('propietario_transporte'), 'Propietario')
  assert.equal(getUnionMemberCategoryLabel('hijo_propietario'), 'Hijo de propietario')
  assert.equal(getUnionMemberCategoryLabel('conductor'), 'Chofer')
  assert.equal(getUnionMemberCategoryLabel('socio_general'), 'General')
  assert.deepEqual(getUnionMemberCategoryOptions('socio_general').at(-1), {
    value: 'socio_general',
    label: 'General (histórico)',
  })
})
