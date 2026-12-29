'use strict';

const { app, assert } = require('egg-mock/bootstrap');

describe('test/app/controller/home.test.js', () => {
  it('should assert', () => {
    const pkg = require('../../../package.json');
    assert(app.config.keys.startsWith(pkg.name));

    // const ctx = app.mockContext({});
    // yield ctx.service.xx();
  });

  it('serves the Hi Design site from /', () => {
    return app.httpRequest()
      .get('/')
      .expect(200)
      .expect(/<title>Hi Design/);
  });

  it('serves root static assets and keeps the existing public route', async () => {
    await app.httpRequest()
      .get('/public/brand-icon.svg')
      .expect(200);
    await app.httpRequest()
      .get('/guide.html')
      .expect(200)
      .expect(/操作指南/);
    await app.httpRequest()
      .get('/images/hi-design-logo.svg')
      .expect(200);
  });
});
