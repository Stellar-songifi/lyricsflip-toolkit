import { HealthCheckService, TypeOrmHealthIndicator } from '@nestjs/terminus';
import { StellarHealthIndicator } from './health/stellar.health';
import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        { provide: HealthCheckService, useValue: { check: jest.fn() } },
        { provide: TypeOrmHealthIndicator, useValue: { pingCheck: jest.fn() } },
        { provide: StellarHealthIndicator, useValue: { isHealthy: jest.fn() } },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  it('reports ok status', () => {
    expect(appController.getHealth().status).toBe('ok');
  });
});
