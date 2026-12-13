#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { SmartGreenhouseStack } from "../lib/smart-greenhouse-stack.js";

const app = new App();

new SmartGreenhouseStack(app, "SmartGreenhouseStack", {
  description: "Smart Greenhouse serverless IoT platform (IoT Core, Lambda, DynamoDB, API Gateway, Cognito, CloudFront)"
});

