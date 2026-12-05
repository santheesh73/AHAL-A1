import { price } from './service';

const app: any = {};

function show(req: any) {
  return price(req.params.id);
}

app.get('/items/:id', show);
app.post('/items', (req: any) => {
  return price(req.body.id);
});
