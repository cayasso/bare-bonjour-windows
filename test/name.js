const test = require('brittle')
const { instanceOf } = require('../lib/name')

test('instanceOf takes the name out of a full instance name', (t) => {
  t.is(instanceOf('a1b2c3._bbtest._udp.local', '_bbtest._udp'), 'a1b2c3')
  t.is(instanceOf('a1b2c3._bbtest._udp.local.', '_bbtest._udp'), 'a1b2c3', 'a trailing dot')
  t.is(instanceOf('a1b2c3._BBTEST._UDP.LOCAL', '_bbtest._udp'), 'a1b2c3', 'any case')
  t.is(
    instanceOf('My.Service._bbtest._udp.local', '_bbtest._udp'),
    'My.Service',
    'dots in the name'
  )
  t.is(instanceOf('é😀._bbtest._udp.local', '_bbtest._udp'), 'é😀', 'UTF-8')
})

test('instanceOf refuses another type or no name', (t) => {
  t.is(instanceOf('a1b2c3._other._udp.local', '_bbtest._udp'), null)
  t.is(instanceOf('a1b2c3._bbtest._tcp.local', '_bbtest._udp'), null)
  t.is(instanceOf('._bbtest._udp.local', '_bbtest._udp'), null)
  t.is(instanceOf('_bbtest._udp.local', '_bbtest._udp'), null)
  t.is(instanceOf('', '_bbtest._udp'), null)
})
