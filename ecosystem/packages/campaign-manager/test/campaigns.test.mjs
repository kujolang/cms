import assert from "node:assert/strict";
import { test } from "node:test";
import { campaignLink, campaignReport, validateCampaign } from "../src/index.mjs";
import sample from "../examples/spring.json" with { type: "json" };

test("creates first-party attributed links without inheriting private URL components", () => {
  const url = new URL(campaignLink(sample, "https://community.example"));
  assert.equal(url.pathname, "/page/open-house");
  assert.equal(url.searchParams.get("utm_campaign"), "spring-open-house");
  assert.equal(url.searchParams.get("utm_medium"), "email");
  for (const unsafe of ["//another.example/page/open-house", "/page/open-house?key=fixture", "/page/../other", "/dashboard"]) {
    assert.throws(() => validateCampaign({ ...sample, landing: unsafe }), /published/);
  }
});

test("reports attributed landing and conversion counts without treating views as conversions", () => {
  const { key, landing, conversion_event } = sample;
  const record = { campaign: key, day: "2026-02-03", path: landing };
  const results = campaignReport(sample, { truncated: true, rows: [
    { ...record, event: "page_view", count: 4 },
    { ...record, path: "/page/other", event: "page_view", count: 8 },
    { ...record, path: "/page/done", event: conversion_event, count: 2 },
    { ...record, campaign: "other", event: conversion_event, count: 8 },
  ] });
  assert.deepEqual(results, {
    campaign: key, landings: 4, conversions: 2, truncated: true,
    days: [{ day: "2026-02-03", landings: 4, conversions: 2 }],
  });
  assert.throws(() => campaignReport(sample, { truncated: false, rows: [{ ...record, count: 1.2 }] }), /count/);
});

test("saved campaign reports reject invalid calendar dates", () => {
  const report = { truncated: false, rows: [{ day: "2026-02-30", count: 1, campaign: sample.key,
    event: "page_view", path: sample.landing }] };
  assert.throws(() => campaignReport(sample, report), /Invalid Analytics count/u);
});

test("Studio routes keep their public path and approved parameters while resolving singular CMS models",async()=>{
  const {cmsLanding}=await import("../src/index.mjs");
  for(const kind of ["article","page"]){
    const campaign={...sample,landing:"/"+kind+"s/spring",parameters:{lang:"fr-CA",plan:"annual"}};
    const url=new URL(campaignLink(campaign,"https://studio.example"));
    assert.equal(cmsLanding(campaign),"/"+kind+"/spring");
    assert.equal(url.pathname,campaign.landing);
    assert.equal(url.searchParams.get("lang"),"fr-CA");
    assert.equal(url.searchParams.get("plan"),"annual");
    assert.deepEqual(url.searchParams.getAll("utm_campaign"),[sample.key]);
    for(const key of ["utm_medium","UTM_SOURCE","token","redirect"])assert.throws(()=>campaignLink({...campaign,parameters:{[key]:"other"}},"https://studio.example"));
  }
});
