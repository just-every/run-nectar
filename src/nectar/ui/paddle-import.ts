// The Paddle part of the move-in page: what the owner reads first, and which lists to upload.
import { fileField, h } from './html'

export const paddleIntro = () => h`<strong>Paddle is the seller today, and pays the sales tax and VAT itself. For every customer you start here, your company becomes the seller and owes that tax.</strong>
  Nectar adds at most one rate you declare, and does not work out, report or pay tax. Cards, PayPal and wallets stay at Paddle.
  Upload the lists of the customers who move, each merged into one <code>data</code> array.`

export const paddleFields = () => h`${fileField('Manifest (manifest.json)', 'manifest', { required: true, accept: '.json', hint: 'Include source: paddle, and each file’s count and has_more: false.' })}
  ${fileField('Customers (GET /customers)', 'customers', { required: true, accept: '.json' })}${fileField('Addresses (GET /customers/{id}/addresses), all in one file', 'addresses', { required: true, accept: '.json' })}
  ${fileField('Businesses (GET /customers/{id}/businesses), all in one file', 'businesses', { required: true, accept: '.json' })}${fileField('Subscriptions (GET /subscriptions)', 'subscriptions', { required: true, accept: '.json' })}
  ${fileField('Transactions (GET /transactions)', 'transactions', { required: true, accept: '.json' })}${fileField('Discounts (GET /discounts), when any subscription has one', 'discounts', { accept: '.json' })}`
