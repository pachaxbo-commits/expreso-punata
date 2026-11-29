import test from 'node:test'
import assert from 'node:assert/strict'
import { readableError } from '../../src/utils/readableError.ts'

test('conserva el mensaje legible de Firebase y usa un texto seguro para errores desconocidos', () => {
  assert.equal(readableError({ code: 'functions/permission-denied', message: 'No tiene acceso a esta sucursal.' }, 'Error general'), 'No tiene acceso a esta sucursal.')
  assert.equal(readableError(new Error('La operación no terminó.'), 'Error general'), 'La operación no terminó.')
  assert.equal(readableError({ message: '' }, 'Error general'), 'Error general')
  assert.equal(readableError(null, 'Error general'), 'Error general')
})
