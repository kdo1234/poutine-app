#!/usr/bin/env node
import { loadRulePackage, validateRulePackage } from './poutine-rules.mjs'

validateRulePackage(loadRulePackage())
console.log('Poutine rules are valid.')
